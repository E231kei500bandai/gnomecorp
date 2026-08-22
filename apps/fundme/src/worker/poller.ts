import "dotenv/config";
import { Client } from "pg";
import { pollOnce, probeTreasury } from "@/server/ingest";
import { retryStuckWithdrawals, sweepExpiredWallets } from "@/lib/withdrawals";
import { retryStuckPayouts, autoForwardCampaigns } from "@/lib/campaign-payouts";
import { retryStuckFirmWithdrawals, sweepFirmToOwner } from "@/lib/firm-withdrawals";
import { retryStuckFirmPayouts } from "@/lib/firm-payouts";
import { getOperatingBalance } from "@/lib/reconcile";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { isPaymentsPaused, setTreasuryDown } from "@/lib/site-settings";
import { reconcileSuperAdmins } from "@/lib/roles";

/**
 * Standalone deposit-ingestion worker.
 *
 *   npm run worker         # loop forever
 *   npm run worker -- once # single cycle then exit (handy for tests)
 *
 * A Postgres advisory lock on a DEDICATED connection guarantees only one looping
 * instance ingests at a time (the lock is held for the process lifetime and
 * released when the connection closes).
 */

const ADVISORY_LOCK_KEY = 4242424242;
const RETRY_EVERY = 8; // retry stuck outflows roughly every Nth poll
const AUTO_FORWARD_EVERY = 2; // forward auto-forward escrow every Nth poll (keeps Treasury request rate well under the limit)
const TREASURY_FAILS_TO_TRIP = 3; // consecutive probe failures before auto-locking payments
// Minimize-custody jobs, on their own cadence + offset so they don't all fire on the same tick as
// auto-forward/retry (which would spike the Treasury send rate and risk the treasury-down auto-lock).
const WALLET_SWEEP_EVERY = 5; // auto-return expired wallet balances every ~Nth poll
const FIRM_SWEEP_EVERY = 15; // drain firm float toward the buffer every ~Nth poll (gated by FIRM_SWEEP_ENABLED)
const DEFICIT_CHECK_EVERY = 8; // surface an OPERATING deficit every ~Nth poll

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Re-attempt any reserved-but-unsent outflows (idempotency-key safe). */
async function retryStuckTransfers(): Promise<void> {
  try {
    // Payments paused: don't re-send outflows. Inside the try so a transient read
    // error (e.g. the column not yet migrated mid-deploy) skips rather than crashes.
    if (await isPaymentsPaused()) return;
    await retryStuckWithdrawals();
    await retryStuckPayouts();
    await retryStuckFirmWithdrawals();
    await retryStuckFirmPayouts();
  } catch (err) {
    console.error("[poller] retry-stuck error:", err);
  }
}

/** Auto-return USER wallet balances that have been held longer than the hold window. */
async function runWalletSweep(): Promise<void> {
  try {
    if (await isPaymentsPaused()) return;
    const n = await sweepExpiredWallets();
    if (n > 0) console.log(`[poller] auto-returned ${n} expired wallet balance(s)`);
  } catch (err) {
    console.error("[poller] wallet-sweep error:", err);
  }
}

/** Drain the firm's own float (FEE + OPERATING) toward the buffer. Self-gated by FIRM_SWEEP_ENABLED. */
async function runFirmSweep(): Promise<void> {
  try {
    const r = await sweepFirmToOwner();
    if (r && r.status === "SENT") console.log(`[poller] swept firm float ${r.amount} to ${r.recipient}`);
  } catch (err) {
    console.error("[poller] firm-sweep error:", err);
  }
}

/** Surface an OPERATING deficit (float under-backed at the zero buffer) as a log + audit alert. */
async function checkOperatingDeficit(): Promise<void> {
  try {
    const op = await getOperatingBalance();
    if (op.isNegative()) {
      console.warn(`[poller] OPERATING deficit ${op.toFixed(2)} - firm float is under-backed`);
      await audit({ actorType: "SYSTEM", action: "firm.operating_deficit", data: { operating: op.toFixed(2) } });
    }
  } catch (err) {
    console.error("[poller] operating-deficit check error:", err);
  }
}

/** Forward auto-forward campaign escrow (e.g. government relief) to its destination.
 *  Runs every cycle so donations reach the account within seconds. Skips when paused. */
async function runAutoForward(): Promise<void> {
  try {
    if (await isPaymentsPaused()) return;
    const n = await autoForwardCampaigns();
    if (n > 0) console.log(`[poller] auto-forwarded ${n} campaign payout(s)`);
  } catch (err) {
    console.error("[poller] auto-forward error:", err);
  }
}

/** Re-assert the env-rooted SUPER_ADMIN owner role. Cheap; failure is non-fatal. */
async function reconcileRoles(): Promise<void> {
  try {
    const { promoted, demoted } = await reconcileSuperAdmins();
    if (promoted > 0) console.log(`[poller] promoted ${promoted} owner account(s) to super-admin from env allowlist`);
    if (demoted > 0) console.log(`[poller] demoted ${demoted} drifted super-admin(s) to admin (not in env allowlist)`);
  } catch (err) {
    console.error("[poller] super-admin reconcile error:", err);
  }
}

async function runOnce(): Promise<void> {
  const res = await pollOnce();
  console.log("[poller] cycle:", JSON.stringify(res));
  await reconcileRoles();
  await runAutoForward();
  await runWalletSweep();
  await runFirmSweep();
  await checkOperatingDeficit();
  await retryStuckTransfers();
}

async function main(): Promise<void> {
  const once = process.argv.slice(2).includes("once");

  if (once) {
    await runOnce();
    await prisma.$disconnect();
    process.exit(0);
  }

  const interval = Number(process.env.POLL_INTERVAL_MS ?? 4000);

  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  // Dedicated connection holds the advisory lock for our lifetime.
  const lockClient = new Client({ connectionString: process.env.DATABASE_URL });
  await lockClient.connect();

  // Wait for the lock instead of exiting on contention. During a rolling deploy
  // the previous instance still holds it; if we exited here Railway would just
  // crash-loop the new instance and the deploy would never complete. Staying
  // alive lets Railway SIGTERM the old instance, releasing the lock to us.
  let locked = false;
  while (!stopping && !locked) {
    const { rows } = await lockClient.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock($1) AS locked",
      [ADVISORY_LOCK_KEY],
    );
    locked = rows[0]?.locked ?? false;
    if (!locked) {
      console.log("[poller] advisory lock held by another instance - waiting to take over...");
      await sleep(3000);
    }
  }
  if (!locked) {
    // Asked to stop before we ever acquired the lock.
    await lockClient.end();
    await prisma.$disconnect();
    process.exit(0);
  }

  console.log(`[poller] acquired lock; started (interval ${interval}ms). Ctrl-C to stop.`);
  await reconcileRoles(); // promote the env-rooted owner on startup

  let i = 0;
  let treasuryFails = 0;
  while (!stopping) {
    // Auto site-lock: probe the Treasury and toggle the `treasuryDown` flag, which
    // drives the payments-pause banner + the money guards. Hysteresis (require
    // several consecutive failures) avoids flapping the lock on a transient blip.
    let treasuryUp = true;
    try {
      treasuryUp = await probeTreasury();
      if (treasuryUp) {
        treasuryFails = 0;
        if (await setTreasuryDown(false)) console.log("[poller] Treasury reachable again - auto-lock cleared");
      } else {
        treasuryFails++;
        if (treasuryFails >= TREASURY_FAILS_TO_TRIP && (await setTreasuryDown(true))) {
          console.log(`[poller] Treasury unreachable (${treasuryFails} consecutive) - payments auto-locked`);
        }
      }
    } catch (err) {
      console.error("[poller] treasury probe error:", err);
    }

    // Treasury reads/sends only when reachable; nothing else runs in this loop.
    if (treasuryUp) {
      try {
        const res = await pollOnce();
        if (res.bootstrapped || res.processed > 0) {
          console.log("[poller]", JSON.stringify(res));
        }
      } catch (err) {
        console.error("[poller] cycle error:", err);
      }
      if (i % AUTO_FORWARD_EVERY === 0) {
        try {
          await runAutoForward();
        } catch (err) {
          console.error("[poller] auto-forward loop error:", err);
        }
      }
      // Staggered offsets so these don't pile onto the auto-forward/retry ticks.
      if (i % WALLET_SWEEP_EVERY === 1) await runWalletSweep();
      if (i % FIRM_SWEEP_EVERY === 3) await runFirmSweep();
      if (i % DEFICIT_CHECK_EVERY === 4) await checkOperatingDeficit();
      if (i % RETRY_EVERY === 0) {
        await retryStuckTransfers();
        await reconcileRoles();
      }
    }
    i++;
    await sleep(interval);
  }

  console.log("[poller] stopping, releasing lock.");
  await lockClient.query("SELECT pg_advisory_unlock($1)", [ADVISORY_LOCK_KEY]);
  await lockClient.end();
  await prisma.$disconnect();
  process.exit(0);
}

main().catch((err) => {
  console.error("[poller] fatal:", err);
  process.exit(1);
});
