import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { notifyOnce } from "@/lib/discord";
import { pruneJobRuns } from "@/lib/jobrun";
import { loadStation } from "@/lib/radio/station";

/**
 * What an operator would notice if they were watching, checked every five minutes.
 *
 * Every alert here is a condition that is silent from the outside. A station with a
 * two hour log sounds identical to one with a six hour log until the moment it runs
 * out; a stalled render queue sounds like nothing at all, because the render path is
 * never in the listener path. That is the whole reason this job exists.
 *
 * Nothing here changes anything. It reads, it reports, and it alerts through
 * notifyOnce so a condition that persists for a week does not post 2,000 messages.
 */

/** Below this the horizon is short enough that one failed compile reaches the air. */
const MIN_LOG_DEPTH_HOURS = 2;
/** Unfilled positions in the built log before it is worth an operator's attention. */
const MAX_UNSCHEDULED = 10;
/** Silence between two items. Anything above this is audible. */
const MAX_GAP_MS = 1_000;
/** A queued render older than this is stalled, not busy. */
const MAX_RENDER_AGE_HOURS = 24;

export interface HealthJobResult {
  logDepthHours: number;
  itemsAhead: number;
  unscheduled: number;
  gaps: number;
  worstGapMs: number;
  queuedRenders: number;
  oldestRenderHours: number | null;
  quarantined: number;
  alerts: string[];
}

export async function healthJob(opts: { slug?: string; now?: Date } = {}): Promise<HealthJobResult> {
  const ctx = await loadStation({ slug: opts.slug });
  const station = ctx.station;
  const now = opts.now ?? new Date();

  const [ahead, unscheduled, queued, oldestRender, quarantined] = await Promise.all([
    prisma.logItem.findMany({
      where: { stationId: station.id, droppedAt: null, startAt: { gte: new Date(now.getTime() - 3_600_000) } },
      orderBy: { startAt: "asc" },
      select: { startAt: true, durationMs: true, seq: true },
    }),
    prisma.logItem.count({
      where: { stationId: station.id, startAt: { gte: now }, unscheduledReason: { not: null }, droppedAt: null },
    }),
    // Scoped through the track to this station. A deployment runs one station, so the
    // difference is invisible in production and is what makes the numbers mean
    // something on a shared development database. A job with no track attached (a
    // future render kind) is not counted here and needs its own check.
    prisma.audioJob.count({ where: { state: "QUEUED", track: { stationId: station.id } } }),
    prisma.audioJob.findFirst({
      where: { state: "QUEUED", track: { stationId: station.id } },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    }),
    prisma.audioJob.count({ where: { state: "QUARANTINED", track: { stationId: station.id } } }),
  ]);

  const endMs = ahead.length ? Math.max(...ahead.map((r) => r.startAt.getTime() + r.durationMs)) : now.getTime();
  const logDepthHours = Math.max(0, (endMs - now.getTime()) / 3_600_000);

  // A gap is measured between consecutive items, so it catches a hole the compiler left
  // and a dropped row nothing covered. Items are never expected to overlap; a negative
  // difference would be a compiler bug and is not a gap, so it is ignored here.
  let gaps = 0;
  let worstGapMs = 0;
  for (let i = 1; i < ahead.length; i++) {
    const prevEnd = ahead[i - 1].startAt.getTime() + ahead[i - 1].durationMs;
    const gap = ahead[i].startAt.getTime() - prevEnd;
    if (gap > MAX_GAP_MS) {
      gaps += 1;
      worstGapMs = Math.max(worstGapMs, gap);
    }
  }

  const oldestRenderHours = oldestRender
    ? (now.getTime() - oldestRender.createdAt.getTime()) / 3_600_000
    : null;

  const alerts: string[] = [];
  const raise = async (key: string, line: string): Promise<void> => {
    alerts.push(line);
    await notifyOnce(`${station.slug}:${key}`, `GnomeRadio ${station.slug}: ${line}`);
  };

  if (logDepthHours < MIN_LOG_DEPTH_HOURS) {
    await raise("log-depth", `log depth is ${logDepthHours.toFixed(1)}h, under the ${MIN_LOG_DEPTH_HOURS}h floor`);
  }
  if (unscheduled > MAX_UNSCHEDULED) {
    await raise("unscheduled", `${unscheduled} unfilled positions in the built log`);
  }
  if (gaps > 0) {
    await raise("gaps", `${gaps} gap(s) in the compiled log, worst ${worstGapMs} ms`);
  }
  if (oldestRenderHours !== null && oldestRenderHours > MAX_RENDER_AGE_HOURS) {
    await raise("render-queue", `oldest queued render is ${oldestRenderHours.toFixed(1)}h old`);
  }
  if (quarantined > 0) {
    await raise("quarantine", `${quarantined} render job(s) quarantined`);
  }

  // Folded in here rather than given a job of its own: it is one delete on a five
  // minute cadence, and a table that exists to be read for a week should not need a
  // scheduler entry to stop growing.
  await pruneJobRuns(14, now).catch((err) => {
    console.warn("[radio:health] JobRun prune failed", err);
  });

  return {
    logDepthHours: Math.round(logDepthHours * 10) / 10,
    itemsAhead: ahead.length,
    unscheduled,
    gaps,
    worstGapMs,
    queuedRenders: queued,
    oldestRenderHours: oldestRenderHours === null ? null : Math.round(oldestRenderHours * 10) / 10,
    quarantined,
    alerts,
  };
}
