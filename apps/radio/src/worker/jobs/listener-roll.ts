import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { loadStation } from "@/lib/radio/station";

/**
 * ListenerSample retention.
 *
 * The rows themselves are written by the /api/now heartbeat on the web service, once
 * per minute per station. This job is the other half: roll per-minute samples older
 * than a day into one row per hour, and drop everything past 30 days.
 *
 * Radio must not grow its database without bound, and this is the table that would do
 * it first: one row a minute is half a million rows a year per station, all of it in
 * service of a retention chart nobody reads at minute resolution after the first day.
 *
 * The hourly row keeps the PEAK of its minutes rather than the mean. Concurrency is the
 * number an operator makes decisions with, and an average over an hour hides exactly
 * the moment the station was busiest.
 */

/** Samples younger than this keep their minute resolution. */
const RAW_WINDOW_MS = 24 * 3_600_000;
const HOUR_MS = 3_600_000;
const KEEP_DAYS = 30;

/** Rows read per run. A backlog drains over several ticks rather than in one long query. */
const MAX_PER_RUN = 5_000;

export interface ListenerRollResult {
  scanned: number;
  rolled: number;
  removed: number;
  pruned: number;
}

export async function listenerRollJob(opts: { slug?: string; now?: Date } = {}): Promise<ListenerRollResult> {
  const ctx = await loadStation({ slug: opts.slug });
  const stationId = ctx.station.id;
  const now = opts.now ?? new Date();

  const pruned = await prisma.listenerSample.deleteMany({
    where: { stationId, at: { lt: new Date(now.getTime() - KEEP_DAYS * 86_400_000) } },
  });

  const cutoff = new Date(now.getTime() - RAW_WINDOW_MS);
  const rows = await prisma.listenerSample.findMany({
    where: { stationId, at: { lt: cutoff } },
    orderBy: { at: "asc" },
    take: MAX_PER_RUN,
    select: { id: true, at: true, web: true, relay: true },
  });

  const buckets = new Map<number, { keep: string; web: number; relay: number; drop: string[]; atHour: boolean }>();
  for (const row of rows) {
    const hour = Math.floor(row.at.getTime() / HOUR_MS) * HOUR_MS;
    const hit = buckets.get(hour);
    if (!hit) {
      buckets.set(hour, {
        keep: row.id,
        web: row.web,
        relay: row.relay,
        drop: [],
        atHour: row.at.getTime() === hour,
      });
      continue;
    }
    hit.web = Math.max(hit.web, row.web);
    hit.relay = Math.max(hit.relay, row.relay);
    hit.drop.push(row.id);
  }

  let rolled = 0;
  let removed = 0;
  for (const [hour, b] of buckets) {
    // Already a single row sitting on the hour boundary: this bucket has been rolled
    // before, so re-running writes nothing. That is what makes the job idempotent.
    if (!b.drop.length && b.atHour) continue;
    await prisma.$transaction([
      prisma.listenerSample.update({
        where: { id: b.keep },
        data: { at: new Date(hour), web: b.web, relay: b.relay },
      }),
      prisma.listenerSample.deleteMany({ where: { id: { in: b.drop } } }),
    ]);
    rolled += 1;
    removed += b.drop.length;
  }

  return { scanned: rows.length, rolled, removed, pruned: pruned.count };
}
