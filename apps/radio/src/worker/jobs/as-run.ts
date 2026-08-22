import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import type { AssetKind } from "@/generated/prisma/enums";
import { loadStation } from "@/lib/radio/station";

/**
 * The as-run log: one Spin row per log item that actually aired.
 *
 * Spin is the table an airplay claim is adjudicated against and the table an artist's
 * public spin count is drawn from, so two properties are load-bearing.
 *
 * IT IS WRITTEN ONLY HERE. Nothing else in the app may insert a Spin. The compiler
 * writes intent, this writes history, and collapsing the two would mean a recompile
 * could rewrite what already aired.
 *
 * A RE-RUN IS A NO-OP. The unique key on (stationId, seq) is the mechanism, not the
 * convention: seq is a pure function of (hourKey, ordinal), so an hour recompiled after
 * the fact cannot mint a second spin for a position that already has one.
 *
 * An item is only recorded once it has FINISHED. Recording at its start would mean
 * durationPlayedMs is a guess that nothing ever corrects, and half an item in the
 * as-run log is worse than the same item sixty seconds later.
 */

/** Items per run. At a 60 second cadence this covers a very long outage in a few ticks. */
const MAX_PER_RUN = 250;

/** How far back to look on a cold start with no spins at all. */
const COLD_START_LOOKBACK_MS = 2 * 3_600_000;

/** A listener sample this far from an item's midpoint is not about that item. */
const SAMPLE_MATCH_MS = 10 * 60_000;

export interface AsRunJobResult {
  written: number;
  from?: string;
  to?: string;
  pending?: number;
}

/**
 * What the spin is attributed to. FILLER and EVERGREEN are the evergreen loop covering
 * a hole, which is exactly the thing an operator wants to be able to count separately
 * from rotation.
 */
function sourceFor(kind: AssetKind): string {
  if (kind === "FILLER" || kind === "EVERGREEN") return "FALLBACK";
  return "ROTATION";
}

export async function asRunJob(opts: { slug?: string; now?: Date } = {}): Promise<AsRunJobResult> {
  const ctx = await loadStation({ slug: opts.slug });
  const stationId = ctx.station.id;
  const now = opts.now ?? new Date();

  const newest = await prisma.spin.findFirst({
    where: { stationId },
    orderBy: { airedAt: "desc" },
    select: { airedAt: true },
  });
  const since = newest?.airedAt ?? new Date(now.getTime() - COLD_START_LOOKBACK_MS);

  const candidates = await prisma.logItem.findMany({
    where: { stationId, droppedAt: null, startAt: { gte: since, lte: now } },
    orderBy: { startAt: "asc" },
    take: MAX_PER_RUN,
    select: { seq: true, trackId: true, kind: true, startAt: true, durationMs: true, createdAt: true },
  });

  // Only what has finished, and only what could actually have gone out.
  //
  // The second half is the cold start. A station compiled at 10:17 writes the whole
  // 10:00 hour, including seventeen minutes of items whose air time is already in the
  // past. Nothing played them, and counting them would hand every one of those tracks a
  // spin, a play count and a lastAiredAt that no listener ever heard. An item whose end
  // precedes the row that scheduled it did not air, whatever the log says.
  const aired = candidates.filter(
    (r) =>
      r.startAt.getTime() + r.durationMs <= now.getTime() &&
      r.startAt.getTime() + r.durationMs > r.createdAt.getTime(),
  );
  if (!aired.length) {
    return { written: 0, pending: candidates.length };
  }

  const seqs = aired.map((r) => r.seq);
  const existing = await prisma.spin.findMany({
    where: { stationId, seq: { in: seqs } },
    select: { seq: true },
  });
  const have = new Set(existing.map((r) => r.seq.toString()));
  const missing = aired.filter((r) => !have.has(r.seq.toString()));
  if (!missing.length) return { written: 0, pending: candidates.length - aired.length };

  const windowStart = missing[0].startAt;
  const samples = await prisma.listenerSample.findMany({
    where: { stationId, at: { gte: new Date(windowStart.getTime() - SAMPLE_MATCH_MS), lte: now } },
    orderBy: { at: "asc" },
    select: { at: true, web: true, relay: true },
  });

  /** The sample nearest the item's midpoint, which is the honest figure for "who heard this". */
  const listenersAt = (startMs: number, durationMs: number): number => {
    if (!samples.length) return 0;
    const mid = startMs + durationMs / 2;
    let best = samples[0];
    let bestGap = Math.abs(best.at.getTime() - mid);
    for (const s of samples) {
      const gap = Math.abs(s.at.getTime() - mid);
      if (gap < bestGap) {
        best = s;
        bestGap = gap;
      }
    }
    return bestGap > SAMPLE_MATCH_MS ? 0 : best.web + best.relay;
  };

  const rows = missing.map((r) => ({
    stationId,
    seq: r.seq,
    trackId: r.trackId,
    kind: r.kind,
    airedAt: r.startAt,
    durationPlayedMs: r.durationMs,
    source: sourceFor(r.kind),
    listeners: listenersAt(r.startAt.getTime(), r.durationMs),
  }));

  // skipDuplicates is the backstop rather than the plan: the worker is single instance,
  // so the pre-read above is what keeps the play counts below exact, and the unique key
  // is what keeps a second worker from ever minting a duplicate spin.
  const created = await prisma.spin.createMany({ data: rows, skipDuplicates: true });

  const plays = new Map<string, { n: number; latest: Date }>();
  for (const r of missing) {
    if (!r.trackId) continue;
    const hit = plays.get(r.trackId);
    if (hit) {
      hit.n += 1;
      if (r.startAt > hit.latest) hit.latest = r.startAt;
    } else {
      plays.set(r.trackId, { n: 1, latest: r.startAt });
    }
  }

  const ops: Prisma.PrismaPromise<unknown>[] = [];
  for (const [trackId, { n, latest }] of plays) {
    ops.push(prisma.track.update({ where: { id: trackId }, data: { playCount: { increment: n } } }));
    // Guarded, so a backfill run over old hours cannot walk lastAiredAt backwards and
    // hand a track a separation window it has not earned.
    ops.push(
      prisma.track.updateMany({
        where: { id: trackId, OR: [{ lastAiredAt: null }, { lastAiredAt: { lt: latest } }] },
        data: { lastAiredAt: latest },
      }),
    );
  }
  if (ops.length) await prisma.$transaction(ops);

  return {
    written: created.count,
    from: missing[0].startAt.toISOString(),
    to: missing[missing.length - 1].startAt.toISOString(),
    pending: candidates.length - aired.length,
  };
}
