import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { isCompilePaused } from "@/lib/settings";
import { compileHour, type CompileHourResult } from "@/lib/radio/compile";
import { loadStation } from "@/lib/radio/station";
import { addHours, hourKeyOf } from "@/lib/radio/time";

/**
 * Extend the compiled log towards the station's horizon, at most one hour per tick.
 *
 * One hour per tick is a throughput decision and a blast-radius decision. Compiling
 * six hours in one call would hold the loop for as long as the whole horizon takes and
 * would turn one bad clock edit into six bad hours before anyone could pause it. At a
 * 60 second cadence a cold start fills a 6 hour horizon in 6 minutes, and the evergreen
 * fallback covers the air in the meantime.
 *
 * AN HOUR THAT HAS ALREADY STARTED IS NEVER RECOMPILED. compileHour rebuilds every
 * position in the hour from its own clock, so recompiling the hour that is on air can
 * re-pick a track a listener is part way through. The one exception is an hour with no
 * items at all, which is dead air, and dead air is worse than a reshuffle.
 */

/** Below this the station is running on borrowed time and health says so. */
export const MIN_HORIZON_HOURS = 2;

export interface CompileJobResult {
  skipped?: string;
  hourKey?: string;
  reason?: "missing" | "current-empty" | "refresh";
  itemCount?: number;
  holes?: number;
  changed?: boolean;
  horizonHours?: number;
}

/**
 * Rolling refresh cursor.
 *
 * Once the horizon is full there is still work to do: a clock edit, a newly approved
 * track or a pulled one only reaches the log through a recompile. Walking one future
 * hour per tick means an edit lands within horizon ticks without ever recompiling the
 * whole horizon at once. Module scope, so it survives ticks and resets on restart,
 * which is the right behaviour for a hint.
 */
let refreshCursor = 0;

export async function compileJob(opts: { slug?: string; now?: Date } = {}): Promise<CompileJobResult> {
  if (await isCompilePaused()) return { skipped: "compile_paused" };

  // station_off deliberately does NOT stop the compiler. That switch controls what
  // listeners are told; stopping the machinery behind it would mean the horizon drains
  // during an outage and the station comes back to an empty log.
  const ctx = await loadStation({ slug: opts.slug });
  const station = ctx.station;
  const now = opts.now ?? new Date();
  const horizon = Math.max(1, station.logHorizonHours);
  const first = hourKeyOf(now);
  const hours = Array.from({ length: horizon }, (_, i) => addHours(first, i));

  const counts = await prisma.logItem.groupBy({
    by: ["hourKey"],
    where: { stationId: station.id, hourKey: { in: hours }, droppedAt: null },
    _count: { _all: true },
  });
  const byHour = new Map(counts.map((c) => [c.hourKey, c._count._all]));

  const target = ((): { hourKey: string; reason: "missing" | "current-empty" | "refresh" } => {
    if ((byHour.get(hours[0]) ?? 0) === 0) return { hourKey: hours[0], reason: "current-empty" };
    for (let i = 1; i < hours.length; i++) {
      if ((byHour.get(hours[i]) ?? 0) === 0) return { hourKey: hours[i], reason: "missing" };
    }
    // Everything is built. Walk the future hours so edits land, never hours[0].
    if (hours.length < 2) return { hourKey: hours[0], reason: "refresh" };
    const idx = 1 + (refreshCursor % (hours.length - 1));
    refreshCursor += 1;
    return { hourKey: hours[idx], reason: "refresh" };
  })();

  // hours[0] can only be reached by refresh on a one hour horizon, where there is no
  // future hour to walk and leaving it stale is the worse option.
  const res: CompileHourResult = await compileHour({
    stationId: station.id,
    hourKey: target.hourKey,
    now,
  });

  return {
    hourKey: res.hourKey,
    reason: target.reason,
    itemCount: res.itemCount,
    holes: res.holes,
    changed: res.changed,
    horizonHours: horizon,
  };
}
