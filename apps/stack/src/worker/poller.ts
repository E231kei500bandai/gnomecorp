import "dotenv/config";
import { Client } from "pg";
import { pollOnce, probeTreasury } from "@/server/ingest";
import { retryStuckWithdrawals, sweepExpiredWallets } from "@/lib/withdrawals";
import { retryStuckPayouts, autoForwardPublicationEscrows } from "@/lib/publication-payouts";
import { retryStuckFirmWithdrawals, sweepFirmToOwner } from "@/lib/firm-withdrawals";
import { retryStuckFirmPayouts } from "@/lib/firm-payouts";
import { getOperatingBalance } from "@/lib/reconcile";
import { tickSubscriptions, notifyExpiredPasses } from "@/lib/billing";
import { tickScheduledPosts } from "@/lib/scheduling";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { isPaymentsPaused, setTreasuryDown } from "@/lib/site-settings";
import { reconcileSuperAdmins } from "@/lib/roles";

/**
 * Standalone worker: Treasury deposit ingestion + recurring-subscription billing.
 *
 *   npm run worker         # loop forever
 *   npm run worker -- once # single cycle then exit (handy for tests)
 *
 * A Postgres advisory lock on a DEDICATED connection guarantees only one looping
 * instance runs at a time (the lock is held for the process lifetime and released
 * when the connection closes). NOTE: tsx does not hot-reload; restart the worker
 * after editing poller.ts / billing.ts / ingest.ts.
 */

const ADVISORY_LOCK_KEY = 4242424242;
const RETRY_EVERY = 8; // retry stuck outflows roughly every Nth poll
const BILL_EVERY = 15; // run subscription billing roughly every Nth poll (~60s at 4s)
const TREASURY_FAILS_TO_TRIP = 3; // consecutive probe failures before auto-locking the site
// Minimize-custody jobs, on their own cadence + offset so they don't all fire on the same tick.
const FORWARD_EVERY = 2; // forward publication escrow to authors/members every ~Nth poll
const WALLET_SWEEP_EVERY = 5; // auto-return expired wallet balances every ~Nth poll
const FIRM_SWEEP_EVERY = 15; // drain firm float toward the buffer (gated by FIRM_SWEEP_ENABLED)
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

/** Forward publication escrow to authors/members so little is held custodially. Skips when paused. */
async function runPublicationForward(): Promise<void> {
  try {
    if (await isPaymentsPaused()) return;
    const n = await autoForwardPublicationEscrows();
    if (n > 0) console.log(`[poller] forwarded ${n} publication payout(s)`);
  } catch (err) {
    console.error("[poller] publication-forward error:", err);
  }
}

/** Auto-return USER wallet balances held longer than the hold window. */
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

/** Renew / dun / expire due subscriptions from subscribers' wallets. */
async function runBilling(): Promise<void> {
  try {
    const res = await tickSubscriptions();
    if (res.renewed || res.pastDue || res.expired || res.recovered) {
      console.log("[poller] billing:", JSON.stringify(res));
    }
  } catch (err) {
    console.error("[poller] billing error:", err);
  }
  try {
    const sent = await notifyExpiredPasses();
    if (sent > 0) console.log("[poller] pass-expiry notices:", sent);
  } catch (err) {
    console.error("[poller] pass-expiry error:", err);
  }
}

/** Publish any scheduled posts whose time has come. */
async function runScheduledPosts(): Promise<void> {
  try {
    const res = await tickScheduledPosts();
    if (res.published > 0) console.log("[poller] published scheduled:", res.published);
  } catch (err) {
    console.error("[poller] scheduled-posts error:", err);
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
  await runPublicationForward();
  await runWalletSweep();
  await runFirmSweep();
  await checkOperatingDeficit();
  await retryStuckTransfers();
  await runBilling();
  await runScheduledPosts();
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

    // Treasury reads/sends only when it's reachable; internal billing + scheduled
    // posts keep running regardless. (retryStuckTransfers also self-skips while the
    // lock is on, via isPaymentsPaused.)
    if (treasuryUp) {
      try {
        const res = await pollOnce();
        if (res.bootstrapped || res.processed > 0) {
          console.log("[poller]", JSON.stringify(res));
        }
      } catch (err) {
        console.error("[poller] cycle error:", err);
      }
      // Staggered offsets so these don't pile onto the retry tick.
      if (i % FORWARD_EVERY === 0) await runPublicationForward();
      if (i % WALLET_SWEEP_EVERY === 1) await runWalletSweep();
      if (i % FIRM_SWEEP_EVERY === 3) await runFirmSweep();
      if (i % DEFICIT_CHECK_EVERY === 4) await checkOperatingDeficit();
      if (i % RETRY_EVERY === 0) {
        await retryStuckTransfers();
        await reconcileRoles();
      }
    }
    if (i % BILL_EVERY === 0) await runBilling();
    await runScheduledPosts();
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
