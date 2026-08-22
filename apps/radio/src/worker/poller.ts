import "dotenv/config";
import { prisma } from "@/lib/db";
import { notify, notifyOnce } from "@/lib/discord";
import { withJobRun } from "@/lib/jobrun";
import { StationNotFound, defaultStationSlug, loadStation } from "@/lib/radio/station";

import { asRunJob } from "./jobs/as-run";
import { runAudioJobs } from "./jobs/audio-jobs";
import { compileJob } from "./jobs/compile";
import { healthJob } from "./jobs/health";
import { listenerRollJob } from "./jobs/listener-roll";
import { presignJob } from "./jobs/presign";
import { publishJob } from "./jobs/publish";

/**
 * The GnomeRadio worker: a single-instance wall-clock scheduler. Each job tracks its
 * own cadence and runs when due, every job is idempotent, and an error is logged and
 * alerted but never kills the loop.
 *
 * THE ONE THING THIS DOES THAT apps/pay/src/worker/poller.ts DOES NOT.
 *
 * That file's tick() is a bare `for (const job of jobs) { await job.run() }` with no
 * timeout and no budget (verified at line 175). One slow job delays every job behind
 * it for as long as it takes, and a hung one delays them forever: a wedged Treasury
 * call there stalls deposit ingest, payout dispatch and money-op reconcile with no
 * upper bound and nothing in the logs to say which job is holding the line. On a radio
 * worker the equivalent is a multi-minute ffmpeg render silently stopping the compiler,
 * and the first symptom is dead air four hours later.
 *
 * So this loop bounds two separate things.
 *
 * A PER-JOB TIMEOUT bounds how long the LOOP waits, which is not the same as cancelling
 * the job. Nothing in JavaScript can cancel a promise, and a render that has already
 * spawned ffmpeg is going to finish whatever this file decides. What the timeout buys
 * is that the jobs behind it run on schedule anyway. The job stays marked in flight
 * until it truly settles, so it can never be started a second time on top of itself,
 * which is the failure mode a naive timeout introduces.
 *
 * A TICK DEADLINE bounds how many jobs a single tick may start. Past it, the remaining
 * due jobs are left due and picked up next tick rather than queued behind a backlog.
 *
 * Both are worth porting back to apps/pay, where the same defect sits on the money path.
 */

const SEC = 1000;
const MIN = 60 * SEC;

/** How often the scheduler looks for due work. The shortest cadence below is 30 s. */
const TICK_MS = 15 * SEC;

/** Past this into a tick, no further job is STARTED. Nothing already running is affected. */
const TICK_DEADLINE_MS = 90 * SEC;

export interface Job {
  name: string;
  everyMs: number;
  /** How long the LOOP waits for this job, not how long the job may take. */
  timeoutMs: number;
  run: () => Promise<unknown>;
}

export interface JobState {
  /** When the job last STARTED, so cadence is start to start and a slow job cannot drift. */
  last: number;
  inFlight: boolean;
  /** Set when a run went past its timeout, cleared when that run finally settles. */
  overBudgetSince: number | null;
}

/**
 * Job order is the pipeline order, so a change made this tick reaches the air in the
 * same tick where it can: compile writes the log, publish turns it into manifests,
 * presign keeps their URLs alive, asRun records what has already gone out. The two
 * heavy jobs sit at the back, and health reads the state everything else just wrote.
 */
export const JOBS: Job[] = [
  { name: "compile", everyMs: 1 * MIN, timeoutMs: 60 * SEC, run: () => compileJob() },
  { name: "publish", everyMs: 1 * MIN, timeoutMs: 60 * SEC, run: () => publishJob() },
  { name: "presign", everyMs: 60 * MIN, timeoutMs: 120 * SEC, run: () => presignJob() },
  { name: "asRun", everyMs: 1 * MIN, timeoutMs: 30 * SEC, run: () => asRunJob() },
  // The budget inside runAudioJobs is 60 s, so this timeout is the backstop for a single
  // asset that overruns it rather than the mechanism that makes the job yield.
  { name: "runAudioJobs", everyMs: 30 * SEC, timeoutMs: 150 * SEC, run: () => runAudioJobs() },
  { name: "listenerRoll", everyMs: 5 * MIN, timeoutMs: 60 * SEC, run: () => listenerRollJob() },
  { name: "health", everyMs: 5 * MIN, timeoutMs: 30 * SEC, run: () => healthJob() },
];

export function createStates(jobs: Job[]): Map<string, JobState> {
  return new Map(jobs.map((j) => [j.name, { last: 0, inFlight: false, overBudgetSince: null }]));
}

export interface TickReport {
  started: string[];
  finished: string[];
  /** Ran past its timeout. The loop moved on; the job is still running. */
  overBudget: string[];
  /** Due, but the tick deadline arrived first. Still due next tick. */
  deferred: string[];
  /** Due, but a previous run has not settled yet. */
  busy: string[];
}

export interface TickOptions {
  now?: () => number;
  deadlineMs?: number;
  onFinish?: (job: Job, ok: boolean, ms: number, error?: string) => void;
  onOverBudget?: (job: Job, waitedMs: number) => void;
}

const OVER_BUDGET = Symbol("over-budget");

/**
 * Run one pass over the job table.
 *
 * Exported and free of module state so the scheduling behaviour is testable without a
 * database, a clock or a real job. Everything it needs comes in as an argument.
 */
export async function tick(
  jobs: Job[],
  states: Map<string, JobState>,
  opts: TickOptions = {},
): Promise<TickReport> {
  const now = opts.now ?? Date.now;
  const deadlineMs = opts.deadlineMs ?? TICK_DEADLINE_MS;
  const startedAt = now();
  const report: TickReport = { started: [], finished: [], overBudget: [], deferred: [], busy: [] };

  for (const job of jobs) {
    const state = states.get(job.name);
    if (!state) continue;
    if (now() - state.last < job.everyMs) continue;

    // A run that has not settled owns the job. Starting a second one would put two
    // renders, two compilers or two publishers on the same rows at once.
    if (state.inFlight) {
      report.busy.push(job.name);
      continue;
    }

    // The deadline stops the tick STARTING work. `last` is left alone on purpose, so
    // the job is still due on the next pass rather than skipped for a whole cadence.
    if (now() - startedAt >= deadlineMs) {
      report.deferred.push(job.name);
      continue;
    }

    state.last = now();
    state.inFlight = true;
    report.started.push(job.name);

    const t0 = now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reported = false;
    const finish = (ok: boolean, error?: string): void => {
      if (reported) return;
      reported = true;
      opts.onFinish?.(job, ok, now() - t0, error);
    };

    const settled = job
      .run()
      .then((value) => ({ ok: true as const, value }))
      .catch((err: unknown) => ({ ok: false as const, error: String(err) }));

    // The job promise is tracked to completion whatever the race decides, because that
    // is what clears inFlight. Without this a timed-out job would be started again on
    // the next tick while the first one was still holding its rows.
    void settled.then((res) => {
      state.inFlight = false;
      state.overBudgetSince = null;
      if (timer) clearTimeout(timer);
      finish(res.ok, res.ok ? undefined : res.error);
    });

    const raced = await Promise.race([
      settled,
      new Promise<typeof OVER_BUDGET>((resolve) => {
        timer = setTimeout(() => resolve(OVER_BUDGET), job.timeoutMs);
      }),
    ]);

    if (raced === OVER_BUDGET) {
      state.overBudgetSince = now();
      report.overBudget.push(job.name);
      opts.onOverBudget?.(job, now() - t0);
      continue;
    }

    if (timer) clearTimeout(timer);
    report.finished.push(job.name);
    finish(raced.ok, raced.ok ? undefined : raced.error);
  }

  return report;
}

// --- the process ---

let stopping = false;

function log(name: string, value: unknown): void {
  if (value && typeof value === "object" && Object.keys(value as object).length > 0) {
    console.log(`[radio:${name}]`, JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
  }
}

/**
 * Wrap a job in its heartbeat and its logging. The scheduler above stays free of both,
 * so what it does with a slow job can be tested without a database behind it.
 */
function scheduled(job: Job): Job {
  return {
    ...job,
    run: async () => {
      const outcome = await withJobRun(job.name, job.run);
      if (outcome.ok) {
        log(job.name, outcome.result);
      } else {
        console.error(`[radio:${job.name}] failed`, outcome.error);
        await notifyOnce(`job-failed:${job.name}`, `GnomeRadio worker: ${job.name} failed: ${outcome.error?.slice(0, 300)}`);
      }
      return outcome;
    },
  };
}

/**
 * Wait for the station row before starting the loop.
 *
 * A worker against an unseeded database would otherwise log StationNotFound once a
 * minute forever, which reads like a bug rather than like the one-line fix it is.
 */
async function waitForStation(): Promise<void> {
  const slug = defaultStationSlug();
  for (;;) {
    try {
      const ctx = await loadStation({});
      console.log(`[radio] station ${ctx.station.slug} (${ctx.station.timezone}), horizon ${ctx.station.logHorizonHours}h`);
      return;
    } catch (err) {
      if (err instanceof StationNotFound) {
        console.log(`[radio] no station "${slug}" in the database yet. Run: npm run seed`);
      } else {
        console.error("[radio] could not read the station", err);
      }
      if (stopping) return;
      await new Promise((r) => setTimeout(r, 15 * SEC));
    }
  }
}

async function main(): Promise<void> {
  console.log("[radio] worker started");
  await waitForStation();

  const jobs = JOBS.map(scheduled);
  const states = createStates(jobs);

  while (!stopping) {
    const report = await tick(jobs, states, {
      deadlineMs: TICK_DEADLINE_MS,
      onOverBudget: (job, waited) => {
        console.warn(`[radio:${job.name}] over budget after ${waited} ms; the loop moved on and it is still running`);
        void notifyOnce(
          `job-over-budget:${job.name}`,
          `GnomeRadio worker: ${job.name} exceeded its ${job.timeoutMs} ms budget and is still running`,
          6 * 3_600_000,
        );
      },
    });
    if (report.deferred.length) console.warn("[radio] tick deadline reached, deferred:", report.deferred.join(", "));
    await new Promise((r) => setTimeout(r, TICK_MS));
  }

  await prisma.$disconnect();
  console.log("[radio] worker stopped");
}

/**
 * Only run the loop when this file is the entry point, so importing it from a test does
 * not start a worker. A filename test rather than import.meta, because tsx compiles this
 * to CommonJS and import.meta is not available there.
 */
function isEntrypoint(): boolean {
  const entry = process.argv[1];
  return typeof entry === "string" && /[\\/]poller\.(ts|js)$/.test(entry);
}

if (isEntrypoint()) {
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      if (stopping) process.exit(1);
      console.log(`[radio] ${signal} received, finishing the current tick`);
      stopping = true;
    });
  }

  main().catch(async (err) => {
    console.error("[radio] worker crashed", err);
    await notify(`GnomeRadio worker crashed: ${String(err).slice(0, 300)}`);
    process.exit(1);
  });
}
