import type { NextRequest } from "next/server";

import { getBucket } from "@gnomecorp/bucket";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { admit, listenerCount } from "@/lib/listeners";
import { filterAirable } from "@/lib/radio/clearance";
import { manifestKey, type NowPatch, type NowResponse, type StationMode } from "@/lib/radio/manifest";
import { isStationActive, loadStation, StationNotFound } from "@/lib/radio/station";
import { addHours, hourKeyOf } from "@/lib/radio/time";
import { isStationOff } from "@/lib/settings";

/**
 * The control plane, and in production the only route on the billed path.
 *
 * Everything expensive is deliberately somewhere else: audio and manifests are
 * fetched straight from the bucket, so what a listener costs the estate is this
 * response once a minute. That is why it stays a few hundred bytes, why the poll
 * interval is an environment variable, and why the concurrency cap lives here.
 *
 * It carries five things a client cannot compute for itself: server time to offset
 * its clock against, the station epoch so it knows when to discard what it holds,
 * the two manifest URLs, corrections to already-published items, and the listener
 * heartbeat that this same request performs.
 */

export const dynamic = "force-dynamic";

/** How far ahead corrections are sent. Past this the client will have polled again. */
const PATCH_WINDOW_MS = 20 * 60_000;
/** The longest item we expect, used as the lower bound when finding what is on air. */
const LOOKBACK_MS = 60 * 60_000;

/**
 * Every listener gets the same answer to everything except serverTime and the
 * heartbeat, so the database work is done once for the whole audience rather than
 * once per listener. Short enough that a pull still lands within one poll.
 */
const SNAPSHOT_TTL_MS = 5000;

type Snapshot = Omit<NowResponse, "serverTime" | "listeners">;

let cached: { at: number; body: Snapshot } | null = null;

function offAir(slug: string, mode: StationMode): Snapshot {
  return {
    stationSlug: slug,
    mode,
    epoch: 0,
    pollSeconds: env.pollSeconds(),
    preloadLeadSeconds: env.preloadLeadSeconds(),
    preloadJitterSeconds: env.preloadJitterSeconds(),
    currentManifestUrl: null,
    nextManifestUrl: null,
    patch: [],
    nowPlaying: null,
  };
}

async function buildSnapshot(now: Date): Promise<Snapshot> {
  const slug = env.stationSlug();

  let station;
  try {
    station = (await loadStation({ slug })).station;
  } catch (err) {
    if (err instanceof StationNotFound) return offAir(slug, "OFF");
    throw err;
  }

  if (!isStationActive(station)) return offAir(station.slug, "OFF");

  const hourKey = hourKeyOf(now);
  const nextHourKey = addHours(hourKey, 1);

  const [rows, publishedHours, paused] = await Promise.all([
    prisma.logItem.findMany({
      where: {
        stationId: station.id,
        startAt: { gte: new Date(now.getTime() - LOOKBACK_MS), lt: new Date(now.getTime() + PATCH_WINDOW_MS) },
      },
      orderBy: { startAt: "asc" },
      select: {
        seq: true,
        kind: true,
        startAt: true,
        durationMs: true,
        trackId: true,
        droppedAt: true,
        track: {
          select: { title: true, onAirCreditName: true, artist: { select: { creditName: true } } },
        },
      },
    }),
    // Whether an hour is fetchable is a database fact, not a bucket round trip:
    // the publisher stamps publishedVersion only after the object lands.
    prisma.logItem.groupBy({
      by: ["hourKey"],
      where: {
        stationId: station.id,
        hourKey: { in: [hourKey, nextHourKey] },
        publishedVersion: { not: null },
        droppedAt: null,
      },
      _count: { _all: true },
    }),
    isStationOff(),
  ]);

  const upcoming = rows.filter((r) => r.startAt.getTime() >= now.getTime());
  const cleared = await filterAirable(
    station.id,
    upcoming.map((r) => r.trackId).filter((id): id is string => Boolean(id)),
  );

  const patch: NowPatch[] = [];
  for (const row of upcoming) {
    // Two ways an already-published item stops being airable: the operator dropped
    // it, or clearance withdrew the track under it. Both send the same instruction,
    // because the client's job is identical either way.
    if (row.droppedAt || (row.trackId && !cleared.has(row.trackId))) {
      patch.push({ seq: row.seq.toString(), drop: true });
    }
  }

  const airing = rows.find(
    (r) => r.startAt.getTime() <= now.getTime() && now.getTime() < r.startAt.getTime() + r.durationMs,
  );

  const bucket = getBucket();
  const has = new Set(publishedHours.map((h) => h.hourKey));
  const [currentManifestUrl, nextManifestUrl] = await Promise.all([
    has.has(hourKey) ? bucket.presignGet(manifestKey(station.slug, hourKey)) : Promise.resolve(null),
    has.has(nextHourKey) ? bucket.presignGet(manifestKey(station.slug, nextHourKey)) : Promise.resolve(null),
  ]);

  // FALLBACK rather than OFF for both the kill switch and an exhausted horizon: the
  // listener keeps hearing the evergreen loop instead of dead air, which is what a
  // station does when the automation stops.
  const mode: StationMode = paused || !currentManifestUrl ? "FALLBACK" : "LIVE";

  return {
    stationSlug: station.slug,
    mode,
    epoch: station.epoch,
    pollSeconds: env.pollSeconds(),
    preloadLeadSeconds: env.preloadLeadSeconds(),
    preloadJitterSeconds: env.preloadJitterSeconds(),
    currentManifestUrl,
    nextManifestUrl,
    patch,
    nowPlaying: airing
      ? {
          seq: airing.seq.toString(),
          kind: airing.kind,
          title: airing.track?.title ?? null,
          artist: airing.track?.onAirCreditName || airing.track?.artist?.creditName || null,
          trackId: airing.trackId,
          startAt: airing.startAt.toISOString(),
          durationMs: airing.durationMs,
        }
      : null,
  };
}

async function snapshot(now: Date): Promise<Snapshot> {
  if (cached && now.getTime() - cached.at < SNAPSHOT_TTL_MS) return cached.body;
  const body = await buildSnapshot(now);
  cached = { at: now.getTime(), body };
  return body;
}

const NO_STORE = { "cache-control": "no-store" } as const;

export async function GET(req: NextRequest) {
  const now = new Date();

  // The client id is a random string from sessionStorage, not a cookie and not an
  // identity. Nothing about it is stored past the counter's two minute window.
  const id = req.nextUrl.searchParams.get("c");
  if (id && !admit(id, now.getTime())) {
    return Response.json(
      { error: "at capacity", serverTime: now.getTime() },
      { status: 503, headers: { ...NO_STORE, "retry-after": String(env.pollSeconds()) } },
    );
  }

  let body: Snapshot;
  try {
    body = await snapshot(now);
  } catch (err) {
    // A station whose control plane is down still plays. Reporting FALLBACK with a
    // real serverTime keeps every tuned-in listener on their evergreen loop and in
    // clock sync, which is a better outage than a 500 that stops the audio.
    console.error("[now] snapshot failed", err);
    body = offAir(env.stationSlug(), "FALLBACK");
  }

  const response: NowResponse = {
    serverTime: now.getTime(),
    listeners: listenerCount(now.getTime()),
    ...body,
  };
  return Response.json(response, { headers: NO_STORE });
}
