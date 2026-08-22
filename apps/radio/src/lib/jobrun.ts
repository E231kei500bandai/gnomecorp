import "@/lib/server-guard";
import { prisma } from "@/lib/db";

/**
 * The JobRun heartbeat.
 *
 * One row per run rather than one row per job name, because the questions an operator
 * asks about a station are historical: did the compiler skip an hour overnight, how
 * long has the render queue been draining, when did publishing last succeed. A single
 * upserted row answers none of those.
 *
 * Nothing in here throws. A heartbeat write that failed and propagated would turn a
 * healthy job into a failed one and, worse, would take the scheduler down for the
 * duration of whatever broke the database. The job result is what matters; the
 * bookkeeping around it is best effort.
 */

export interface JobOutcome<T> {
  job: string;
  ok: boolean;
  ms: number;
  result?: T;
  error?: string;
}

const MAX_DETAIL = 2000;
const MAX_ERROR = 500;

/** Serialize a job result for the detail column. BigInt is in range because seq is one. */
function serialize(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value.slice(0, MAX_DETAIL) || null;
  try {
    const s = JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
    if (!s || s === "{}" || s === "null") return null;
    return s.slice(0, MAX_DETAIL);
  } catch {
    return String(value).slice(0, MAX_DETAIL);
  }
}

/**
 * Run a job, recording a heartbeat row around it, and return the outcome rather than
 * throwing. The scheduler needs a value back in every case, including the case where
 * the job threw, so it can log, alert and carry on to the next job.
 */
export async function withJobRun<T>(job: string, fn: () => Promise<T>): Promise<JobOutcome<T>> {
  const startedAt = new Date();
  let runId: string | null = null;
  try {
    const row = await prisma.jobRun.create({ data: { job, startedAt }, select: { id: true } });
    runId = row.id;
  } catch (err) {
    console.error(`[radio:${job}] heartbeat start failed`, err);
  }

  const t0 = Date.now();
  let ok = true;
  let result: T | undefined;
  let error: string | undefined;
  try {
    result = await fn();
  } catch (err) {
    ok = false;
    error = String(err instanceof Error ? (err.stack ?? err.message) : err).slice(0, MAX_ERROR);
  }
  const ms = Date.now() - t0;

  const finish = {
    finishedAt: new Date(),
    ok,
    ms,
    detail: ok ? serialize(result) : (error ?? null),
  };
  try {
    if (runId) await prisma.jobRun.update({ where: { id: runId }, data: finish });
    else await prisma.jobRun.create({ data: { job, startedAt, ...finish } });
  } catch (err) {
    console.error(`[radio:${job}] heartbeat finish failed`, err);
  }

  return { job, ok, ms, result, error };
}

/**
 * A run that was started and never finished is either in flight or was killed with the
 * process. The health job reads this to tell a worker that is busy from one that died
 * mid-job, which look identical from the outside.
 */
export async function lastFinishedRun(job: string): Promise<{ finishedAt: Date; ok: boolean } | null> {
  const row = await prisma.jobRun.findFirst({
    where: { job, finishedAt: { not: null } },
    orderBy: { startedAt: "desc" },
    select: { finishedAt: true, ok: true },
  });
  if (!row?.finishedAt) return null;
  return { finishedAt: row.finishedAt, ok: row.ok === true };
}

/**
 * Drop heartbeat rows past retention.
 *
 * Seven jobs on their launch cadences write roughly 3,500 rows a day. Radio already
 * plans to keep 150k log rows and 150k as-run rows a year, so the one table that
 * exists purely to be read for a week does not get to grow forever alongside them.
 */
export async function pruneJobRuns(keepDays = 14, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - keepDays * 86_400_000);
  const res = await prisma.jobRun.deleteMany({ where: { startedAt: { lt: cutoff } } });
  return res.count;
}
