import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import type { TrackState } from "@/generated/prisma/enums";

/**
 * Airplay clearance, checked at the moment an element starts rather than when the
 * hour was compiled.
 *
 * A rights complaint arrives, the track goes to RIGHTS_HOLD or PULLED, and the
 * counter under `clearance_version` moves. An hour of log built forty minutes ago
 * needs no rebuild: the playout path asks assertAirable before it starts anything,
 * and a held track is substituted with house content.
 *
 * THIS READ FAILS CLOSED, and that is the deliberate inverse of
 * apps/pay/src/lib/settings.ts, which fails OPEN so a broken settings table can
 * never take serving or money-out down on its own. Here an unreadable block list
 * means we do not know whether a track is cleared, and airing something we cannot
 * clear is the failure that costs more than silence. A future maintainer comparing
 * the two files will want to harmonise them; harmonising them in the direction of
 * settings.ts would air infringing material during a database outage.
 */

export const CLEARANCE_VERSION_KEY = "clearance_version";

/** The only two states that may reach air. Everything else is held, gone or unbuilt. */
const AIRABLE_STATES: TrackState[] = ["READY", "IN_ROTATION"];

/** The cleared set is small enough to hold whole, and holding it whole is what lets a miss be an answer rather than a query. */
const SET_TTL_MS = 10_000;
/** The version counter is cheap, so it is read four times more often than the set. */
const VERSION_TTL_MS = 5_000;

interface ClearedSet {
  ids: Set<string>;
  loadedAt: number;
  version: string | null;
}

const sets = new Map<string, ClearedSet>();
let versionCache: { value: string | null; at: number } | null = null;

/** Drops every cached set. Call after a pull, and from tests. */
export function resetClearanceCache(): void {
  sets.clear();
  versionCache = null;
}

/**
 * The single-row counter. A read failure returns null, which the set loader treats
 * as "cannot confirm", so the whole path stays closed rather than serving a set
 * that a pull may already have invalidated.
 */
export async function clearanceVersion(): Promise<string | null> {
  const hit = versionCache;
  if (hit && Date.now() - hit.at < VERSION_TTL_MS) return hit.value;
  try {
    const row = await prisma.appSetting.findUnique({ where: { key: CLEARANCE_VERSION_KEY } });
    const value = row?.value ?? "0";
    versionCache = { value, at: Date.now() };
    return value;
  } catch (err) {
    console.warn("[clearance] version read failed", err);
    versionCache = null;
    return null;
  }
}

/** Moves the counter, which drops every process's cached set within one poll. */
export async function bumpClearanceVersion(): Promise<string> {
  const current = await prisma.appSetting.findUnique({ where: { key: CLEARANCE_VERSION_KEY } });
  const next = String((Number(current?.value ?? "0") || 0) + 1);
  await prisma.appSetting.upsert({
    where: { key: CLEARANCE_VERSION_KEY },
    create: { key: CLEARANCE_VERSION_KEY, value: next },
    update: { value: next },
  });
  resetClearanceCache();
  return next;
}

async function clearedSet(stationId: string): Promise<Set<string> | null> {
  const version = await clearanceVersion();
  const hit = sets.get(stationId);
  if (hit && Date.now() - hit.loadedAt < SET_TTL_MS && hit.version === version && version !== null) {
    return hit.ids;
  }
  if (version === null) return null;

  try {
    const rows = await prisma.track.findMany({
      where: { stationId, state: { in: AIRABLE_STATES }, pulledAt: null },
      select: { id: true },
    });
    const ids = new Set(rows.map((r) => r.id));
    sets.set(stationId, { ids, loadedAt: Date.now(), version });
    return ids;
  } catch (err) {
    console.warn("[clearance] cleared-set read failed; refusing to air", err);
    sets.delete(stationId);
    return null;
  }
}

/**
 * May this track start right now?
 *
 * False for a held track, a pulled track, a track that is not in an airable state,
 * a track id that does not exist, and any read failure at all.
 */
export async function assertAirable(stationId: string, trackId: string | null | undefined): Promise<boolean> {
  if (!trackId) return false;
  const ids = await clearedSet(stationId);
  if (!ids) return false;
  return ids.has(trackId);
}

/** Same answer for a batch, one read. Used by the publisher and the now endpoint. */
export async function filterAirable(stationId: string, trackIds: string[]): Promise<Set<string>> {
  const ids = await clearedSet(stationId);
  if (!ids) return new Set();
  return new Set(trackIds.filter((id) => ids.has(id)));
}
