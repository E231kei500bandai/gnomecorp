import "dotenv/config";
import { prisma } from "@/lib/db";
import { runAudioJobs } from "./jobs/audio-jobs";

/**
 * Drain the render queue once and exit. `npm run render`.
 *
 * The worker renders one budget's worth per tick, which is correct for a station that
 * is on air and wrong for the two cases this exists for: a local machine that has just
 * been seeded, and an operator who has queued a re-render of the catalogue and wants to
 * watch it finish. It shares runAudioJobs with the worker rather than reimplementing
 * the claim, so there is exactly one place where a render can be claimed.
 *
 * Safe to run against a live queue: the claim is the same guarded updateMany, so this
 * and the worker can drain the same queue at once without both taking the same job.
 */

/** Passes before giving up, so a job that keeps requeuing itself cannot loop forever. */
const MAX_PASSES = 200;
const PASS_BUDGET_MS = 5 * 60_000;

async function main(): Promise<void> {
  const totals = { processed: 0, done: 0, failed: 0, quarantined: 0, retrying: 0, reclaimed: 0 };

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const res = await runAudioJobs({ budgetMs: PASS_BUDGET_MS });
    if (res.skipped) {
      console.log(`[render] skipped: ${res.skipped}`);
      break;
    }
    totals.processed += res.processed;
    totals.done += res.done;
    totals.failed += res.failed;
    totals.quarantined += res.quarantined;
    totals.retrying += res.retrying;
    totals.reclaimed += res.reclaimed;
    if (res.processed > 0) console.log(`[render] pass ${pass + 1}:`, JSON.stringify(res));
    // Nothing claimable left. Anything still QUEUED is waiting out a backoff, and
    // spinning here would just burn the queue's retry schedule.
    if (res.processed === 0) break;
  }

  const waiting = await prisma.audioJob.count({ where: { state: "QUEUED" } });
  console.log(`[render] ${JSON.stringify(totals)}, ${waiting} still queued`);
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error("[render] failed", err);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
