import { getBucket } from "@gnomecorp/bucket";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import type { FallbackLoop } from "@/lib/radio/manifest";
import { loadStation, StationNotFound } from "@/lib/radio/station";

/**
 * The evergreen loop.
 *
 * This is the one thing a listener holds that survives the estate being entirely
 * down: the client mirrors it into localStorage on first load, and position in it
 * is a pure function of wall clock, so it needs no server, no manifest and no
 * clock handshake. Three failed polls, an exhausted log horizon, a media error, or
 * the station kill switch all land here.
 *
 * It is therefore ordinary content rather than a placeholder. An EVERGREEN asset is
 * something the station is happy to play unattended at 4am.
 */

export const dynamic = "force-dynamic";

export const FALLBACK_VERSION = 1;

/** An hour is well inside the presigned URL's life and short enough that a new
 *  evergreen asset reaches a long-lived tab the next time it reloads. */
const CACHE_SECONDS = 3600;

const EMPTY: FallbackLoop = { v: FALLBACK_VERSION, epochMs: 0, totalMs: 0, items: [] };

export async function GET() {
  let loop = EMPTY;

  try {
    const { station } = await loadStation({ slug: env.stationSlug() });

    // FILLER is the second choice on purpose: it exists to plug a hole of a known
    // length, and a loop built out of it sounds like a fault rather than a station.
    const rows = await prisma.track.findMany({
      where: {
        stationId: station.id,
        state: { in: ["READY", "IN_ROTATION"] },
        pulledAt: null,
        kind: { in: ["EVERGREEN", "FILLER"] },
        durationMs: { gt: 0 },
        OR: [{ airOpusKey: { not: null } }, { airAacKey: { not: null } }],
      },
      // Stable order, so every listener builds the same loop and the position
      // arithmetic agrees across machines.
      orderBy: [{ kind: "asc" }, { id: "asc" }],
      select: {
        airOpusKey: true,
        airAacKey: true,
        durationMs: true,
        title: true,
        onAirCreditName: true,
        artist: { select: { creditName: true } },
      },
      take: 60,
    });

    const bucket = getBucket();
    const items: FallbackLoop["items"] = [];
    for (const row of rows) {
      const key = row.airOpusKey ?? row.airAacKey;
      if (!key || !row.durationMs) continue;
      items.push({
        url: await bucket.presignGet(key),
        durationMs: row.durationMs,
        title: row.title,
        artist: row.onAirCreditName || row.artist?.creditName || undefined,
      });
    }

    loop = {
      v: FALLBACK_VERSION,
      epochMs: Number(station.evergreenEpochMs),
      totalMs: items.reduce((n, i) => n + i.durationMs, 0),
      items,
    };
  } catch (err) {
    if (!(err instanceof StationNotFound)) console.error("[fallback] build failed", err);
    // An empty loop is a truthful answer: there is nothing to fall back to. The
    // client holds whatever it cached last, which is better than what we can send.
    return Response.json(EMPTY, { headers: { "cache-control": "no-store" } });
  }

  return Response.json(loop, {
    headers: { "cache-control": `public, max-age=${CACHE_SECONDS}, stale-while-revalidate=86400` },
  });
}
