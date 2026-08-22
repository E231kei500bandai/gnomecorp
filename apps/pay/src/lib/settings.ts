import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";

/**
 * AppSetting-backed kill switches + small runtime config, read on hot paths with a
 * 15s in-process cache. Reads FAIL OPEN (a DB error means "not paused") so a broken
 * settings table can never take serving or money-out down on its own; the env master
 * flags (ADS_ENABLED etc.) stay authoritative above these.
 *
 * GnomeRadio's airplay clearance read (apps/radio/src/lib/radio/clearance.ts) is the
 * deliberate INVERSE of this file and fails CLOSED. Do not harmonise the two: an
 * unreadable kill switch here must not take the ad server down, and an unreadable
 * block list there must not put a pulled track on air.
 */

export const SETTING_KEYS = ["ads_serving_paused", "ads_money_out_paused", "cross_site_paused"] as const;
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
export async function setSetting(key: string, value: string, actorId: string): Promise<void> {
  await prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
  cache.set(key, { value, at: Date.now() });
  await audit(actorId, "setting.change", { key, value });
}

async function isTrue(key: SettingKey): Promise<boolean> {
  return (await getSetting(key)) === "true";
}

/** Unit route: serve house tile / no-fill, mint no decisions. */
export function isServingPaused(): Promise<boolean> {
  return isTrue("ads_serving_paused");
}

/** Publisher payouts + advertiser ad withdrawals hold (reserved rows stay reserved). */
export function isMoneyOutPaused(): Promise<boolean> {
  return isTrue("ads_money_out_paused");
}

/** Cross-site transfers refuse new ops (reconcile of existing ops continues). */
export function isCrossSitePaused(): Promise<boolean> {
  return isTrue("cross_site_paused");
}
