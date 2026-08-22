import "dotenv/config";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { env } from "@/lib/env";
import { ingestDeposits } from "@/lib/ads/ingest";
import {
  flushSpend,
  fraudMonitor,
  inventoryHealth,
  pruneDecisions,
  recheckLandings,
  transitionCampaigns,
} from "@/lib/ads/jobs";
import { dispatchPayouts } from "@/lib/ads/payouts";
import { dispatchAdWithdrawals } from "@/lib/ads/withdrawals";
import { expireStaleChallenges } from "@/lib/link/challenge";
import { runAdsReconcileSnapshot } from "@/lib/ads/reconcile-snapshot";
import { reconcileMoneyOps } from "@/lib/money/orchestrator";
import { reconcileAdmins } from "@/lib/roles";
import { whisperMarketSync, whisperSiteSync, whisperTreasurySync } from "@/lib/whisper/sync";
import { whisperCompetitorSync, whisperItemSync, whisperSignHistorySync, whisperSignSync } from "@/lib/whisper/shops";
import { whisperFindings } from "@/lib/whisper/findings";
import { whisperPush } from "@/lib/whisper/push";
import { whisperPartyResolve, whisperPartySync } from "@/lib/whisper/party-job";
import { whisperSnapshot } from "@/lib/whisper/restate";
import { whisperFirmSync } from "@/lib/whisper/ads-rowsets";
import { whisperDetect } from "@/lib/whisper/detect";
import { whisperClassify } from "@/lib/whisper/classify-job";
import { notify } from "@/lib/ads/discord";

/**
 * GnomeAds worker (run as a separate Railway service: `npm run worker`).
 * A single-instance wall-clock scheduler: each job tracks its own cadence and
 * runs when due. Every job is idempotent and safe to re-run, so a restart just
 * re-picks-up. Errors are logged and Discord-alerted but never kill the loop.
 */

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const TICK_MS = 30 * SEC;

interface Job {
  name: string;
  everyMs: number;
  last: number;
  run: () => Promise<unknown>;
}

const jobs: Job[] = [
  { name: "ingestDeposits", everyMs: 1 * MIN, last: 0, run: ingestDeposits },
  { name: "flushSpend", everyMs: 5 * MIN, last: 0, run: flushSpend },
  { name: "transitionCampaigns", everyMs: 5 * MIN, last: 0, run: () => transitionCampaigns() },
  { name: "fraudMonitor", everyMs: 15 * MIN, last: 0, run: () => fraudMonitor() },
  { name: "dispatchPayouts", everyMs: 1 * HOUR, last: 0, run: () => dispatchPayouts() },
  { name: "dispatchAdWithdrawals", everyMs: 1 * MIN, last: 0, run: () => dispatchAdWithdrawals() },
  { name: "expireLinkChallenges", everyMs: 5 * MIN, last: 0, run: () => expireStaleChallenges() },
  { name: "recheckLandings", everyMs: 6 * HOUR, last: 0, run: () => recheckLandings() },
  { name: "inventoryHealth", everyMs: 24 * HOUR, last: 0, run: inventoryHealth },
  { name: "pruneDecisions", everyMs: 24 * HOUR, last: 0, run: () => pruneDecisions() },
  { name: "reconcileMoneyOps", everyMs: 2 * MIN, last: 0, run: () => reconcileMoneyOps() },
  { name: "reconcileAds", everyMs: 1 * HOUR, last: 0, run: () => runAdsReconcileSnapshot() },
  { name: "reconcileAdmins", everyMs: 5 * MIN, last: 0, run: () => reconcileAdmins() },
  // GnomeWhisper (read-only pulls; all no-op while WHISPER_ENABLED is off)
  { name: "whisperTreasurySync", everyMs: 5 * MIN, last: 0, run: () => whisperTreasurySync() },
  { name: "whisperSiteSync", everyMs: 1 * HOUR, last: 0, run: () => whisperSiteSync() },
  { name: "whisperMarketSync", everyMs: 6 * HOUR, last: 0, run: () => whisperMarketSync() },
  // Four requests and roughly three seconds against the upstream rate budget, so a
  // five-minute cadence is about 3.3 percent of one minute's allowance and the two-hour
  // crawl stops bounding how fresh estate sign data can be.
  { name: "whisperSignSync", everyMs: 5 * MIN, last: 0, run: () => whisperSignSync() },
  // After the sign sync, so a newly listed item lands in the spine on the same tick.
  { name: "whisperItemSync", everyMs: 1 * HOUR, last: 0, run: () => whisperItemSync() },
  // Public balance reads, so no firm's token is involved and custody-per-site holds.
  { name: "whisperFirmSync", everyMs: 1 * HOUR, last: 0, run: () => whisperFirmSync() },
  // The competitive frame, with our own signs excluded upstream before aggregation.
  { name: "whisperCompetitorSync", everyMs: 2 * HOUR, last: 0, run: () => whisperCompetitorSync() },
  // Keyset-paged from the newest row we hold, so a growing upstream table cannot skip
  // or duplicate between pages.
  { name: "whisperSignHistorySync", everyMs: 1 * HOUR, last: 0, run: () => whisperSignHistorySync() },
  { name: "whisperDetect", everyMs: 6 * HOUR, last: 0, run: () => whisperDetect() },
  // Drains anything below CLASS_VERSION. A no-op once caught up, so the cadence only
  // bounds how long a rule change takes to reach the whole mirror.
  { name: "whisperClassify", everyMs: 30 * MIN, last: 0, run: () => whisperClassify() },
  // After classify, because the grammar reads the class the classifier assigned.
  { name: "whisperPartySync", everyMs: 30 * MIN, last: 0, run: () => whisperPartySync() },
  // Half the DCAPI allowance and a 45-second wall-clock budget, paged across runs. The
  // worker is single-instance and sequential, so an unbounded lookup pass delays ad
  // ingest and money-op reconcile behind it.
  { name: "whisperPartyResolve", everyMs: 10 * MIN, last: 0, run: () => whisperPartyResolve() },
  // Daily. A snapshot is keyed on the version pair, so it records a period once per
  // definition and a re-run at the same versions writes nothing.
  { name: "whisperSnapshot", everyMs: 24 * HOUR, last: 0, run: () => whisperSnapshot() },
  // Last in the list so it reads a corpus every other job has already refreshed.
  { name: "whisperFindings", everyMs: 15 * MIN, last: 0, run: () => whisperFindings() },
  // After the detectors, so a message is only ever sent about a finding that has just
  // been evaluated.
  { name: "whisperPush", everyMs: 15 * MIN, last: 0, run: () => whisperPush() },
];

/** JSON-serialize a job result for the heartbeat row, truncating oversize payloads. */
function heartbeatResult(res: unknown): Prisma.InputJsonValue | undefined {
  if (res == null) return undefined;
  try {
    const s = JSON.stringify(res);
    if (!s || s === "{}") return undefined;
    return s.length > 1000 ? s.slice(0, 1000) : (JSON.parse(s) as Prisma.InputJsonValue);
  } catch {
    return undefined;
  }
}

/** Heartbeat writes are best-effort: a broken DB must not take the job loop down. */
async function heartbeatStart(name: string, startedAt: Date): Promise<void> {
  try {
    await prisma.jobRun.upsert({
      where: { name },
      create: { name, lastStartedAt: startedAt },
      update: { lastStartedAt: startedAt },
    });
  } catch (err) {
    console.error(`[ads:${name}] heartbeat start failed`, err);
  }
}

async function heartbeatFinish(name: string, startedAt: Date, ok: boolean, error: string | null, res: unknown): Promise<void> {
  const lastResult = heartbeatResult(res);
  const now = new Date();
  const finish = {
    lastFinishedAt: now,
    // Only advanced on success. lastFinishedAt moves on failure too, so a job failing
    // every 5 minutes rendered a 5-minute-old timestamp and read as fresh.
    ...(ok ? { lastSuccessAt: now } : {}),
    ok,
    lastError: error,
    lastResult: lastResult === undefined ? Prisma.DbNull : lastResult,
  };
  try {
    await prisma.jobRun.upsert({
      where: { name },
      create: { name, lastStartedAt: startedAt, runs: 1, ...finish },
      update: { runs: { increment: 1 }, ...finish },
    });
  } catch (err) {
    console.error(`[ads:${name}] heartbeat finish failed`, err);
  }
}

/**
 * Fail fast if ad money is not isolated from GnomePay's coordinator account. Ingest +
 * payouts move real Treasury money via ADS_DEPOSIT_ACCOUNT_ID + ADS_DCAPI_TOKEN; if
 * either were pointed at the coordinator (108394 / DCAPI_BUSINESS_TOKEN) a payout would
 * drain it. When ad money is configured, refuse to run unless it is isolated.
 */
function assertAdsMoneyIsolation(): void {
  const acct = env.adsDepositAccountId();
  const token = env.adsDcapiToken();
  if (acct === 0 || token === "") return; // ingest/payouts disabled, nothing to isolate
  if (!Number.isInteger(acct) || acct <= 0) {
    throw new Error(`ADS_DEPOSIT_ACCOUNT_ID must be a positive integer account id (got "${process.env.ADS_DEPOSIT_ACCOUNT_ID}").`);
  }
  if (acct === env.firmAccountId()) {
    throw new Error(
      `ADS_DEPOSIT_ACCOUNT_ID (${acct}) must not be the GnomePay coordinator account (${env.firmAccountId()}).`,
    );
  }
  const coordinatorToken = (process.env.DCAPI_BUSINESS_TOKEN ?? "").trim();
  if (coordinatorToken && token === coordinatorToken) {
    throw new Error("ADS_DCAPI_TOKEN must be GnomeBeacon's own firm token, not GnomePay's DCAPI_BUSINESS_TOKEN.");
  }
}

async function tick(): Promise<void> {
  const now = Date.now();
  for (const job of jobs) {
    if (now - job.last < job.everyMs) continue;
    job.last = now;
    const startedAt = new Date();
    await heartbeatStart(job.name, startedAt);
    try {
      const res = await job.run();
      if (res && typeof res === "object" && Object.keys(res as object).length > 0) {
        console.log(`[ads:${job.name}]`, JSON.stringify(res));
      } else if (typeof res === "number" && res > 0) {
        console.log(`[ads:${job.name}] ${res}`);
      }
      await heartbeatFinish(job.name, startedAt, true, null, res);
    } catch (err) {
      console.error(`[ads:${job.name}] error`, err);
      await heartbeatFinish(job.name, startedAt, false, String(err).slice(0, 500), undefined);
      await notify(`GnomeBeacon worker: ${job.name} failed: ${String(err).slice(0, 300)}`);
    }
  }
}

async function main(): Promise<void> {
  assertAdsMoneyIsolation();
  if (!env.adsEnabled()) {
    console.log("[ads] ADS_ENABLED is not 'true'; ingest/payouts are no-ops until enabled.");
  }
  console.log("[ads] worker started");
  for (;;) {
    await tick();
    await new Promise((r) => setTimeout(r, TICK_MS));
  }
}

main().catch((err) => {
  console.error("[ads] worker crashed", err);
  process.exit(1);
});
