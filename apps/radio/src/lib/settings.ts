import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";

/**
 * AppSetting-backed kill switches, read on hot paths behind a 15s in-process cache.
 * Ported from apps/pay/src/lib/settings.ts.
 *
 * Reads FAIL OPEN. A database error means "not paused", so a broken settings table
 * can never take the station off air by itself; the operator still has the env-level
 * station status above these.
 *
 * ONE read in this app inverts that and fails CLOSED: rights clearance, in
 * src/lib/radio/clearance.ts. An unreadable block list there means do not start the
 * element. The inversion is deliberate and is commented at both ends, because a
 * maintainer who notices the inconsistency will otherwise harmonise it in the wrong
 * direction and put a pulled track back on air.
 */

export const SETTING_KEYS = [
  /** Station off air: /api/now reports FALLBACK and clients run their evergreen loop. */
  "station_off",
  /** Compiler stops extending the log. The published horizon still plays out. */
  "compile_paused",
  /** Publisher stops writing manifests. Held clients keep their current hour. */
  "publish_paused",
  /** Audio render jobs stay QUEUED. Never touches the listener path. */
  "render_paused",
  /** Studio ingest refuses new uploads. Anything already queued still renders. */
  "submissions_paused",
] as const;

export type SettingKey = (typeof SETTING_KEYS)[number];

const TTL_MS = 15_000;
const cache = new Map<string, { value: string | null; at: number }>();

export async function getSetting(key: string): Promise<string | null> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  try {
    const row = await prisma.appSetting.findUnique({ where: { key } });
    const value = row?.value ?? null;
    cache.set(key, { value, at: Date.now() });
    return value;
  } catch (err) {
    console.warn("[settings] read failed; treating as unset", key, err);
    return hit?.value ?? null;
  }
}

/** Upsert a setting and audit the change. Throws on failure (writes never fail open). */
export async function setSetting(key: SettingKey, value: string, actorId: string): Promise<void> {
  await prisma.appSetting.upsert({
    where: { key },
    create: { key, value, updatedBy: actorId },
    update: { value, updatedBy: actorId },
  });
  cache.set(key, { value, at: Date.now() });
  await audit(actorId, "radio.setting.change", { key, value });
}

/** Every switch and its current state, for the ops screen. One query, not six. */
export async function getAllSettings(): Promise<Record<SettingKey, boolean>> {
  const out = {} as Record<SettingKey, boolean>;
  for (const key of SETTING_KEYS) out[key] = (await getSetting(key)) === "true";
  return out;
}

/** Drop the cache after a write made elsewhere (the worker toggling a switch). */
export function invalidateSettings(): void {
  cache.clear();
}

async function isTrue(key: SettingKey): Promise<boolean> {
  return (await getSetting(key)) === "true";
}

export function isStationOff(): Promise<boolean> {
  return isTrue("station_off");
}

export function isCompilePaused(): Promise<boolean> {
  return isTrue("compile_paused");
}

export function isPublishPaused(): Promise<boolean> {
  return isTrue("publish_paused");
}

export function isRenderPaused(): Promise<boolean> {
  return isTrue("render_paused");
}

export function isSubmissionsPaused(): Promise<boolean> {
  return isTrue("submissions_paused");
}
