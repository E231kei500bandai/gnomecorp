import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { toMoneyString } from "@/lib/money";

/**
 * Site -> GnomePay coordinator calls (the inbound direction). FAIL-OPEN: every
 * function returns null / swallows errors so a slow or down GnomePay never blocks
 * or breaks the site. Gated by GNOMEPAY_LINK_SYNC_ENABLED (default off).
 */

export interface CanonicalLink {
  found: boolean;
  mcUuid: string | null;
  mcName: string | null;
  linkStatus: string | null;
  sites: { site: string; linkedOnSite: boolean }[];
}

/** The canonical MC link GnomePay holds for a Discord account, or null when
 *  disabled / unconfigured / unreachable (caller falls back to micro-deposit). */
export async function resolveCanonicalLink(discordId: string): Promise<CanonicalLink | null> {
  if (!env.gnomepayLinkSyncEnabled()) return null;
  const base = env.gnomepayBaseUrl();
  const token = env.gnomepayServiceToken();
  if (!base || !token) return null;

  try {
    const url = new URL(base.replace(/\/+$/, "") + "/api/identity/resolve");
    url.searchParams.set("discordId", discordId);
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    return (await res.json()) as CanonicalLink;
  } catch {
    return null;
  }
}

/**
 * Tell GnomePay about THIS user's current Minecraft link, so it can be reused on
 * the other GnomeCorp sites. This is what makes "link once on any site, reuse
 * everywhere" self-maintaining (the backfill was only a one-time snapshot).
 *
 * FAIL-OPEN: never throws or blocks - linking must work even if GnomePay is down.
 * Gated by GNOMEPAY_LINK_SYNC_ENABLED. Call after any link is created or changed.
 */
export async function publishUserLinkToGnomePay(userId: string): Promise<void> {
  if (!env.gnomepayLinkSyncEnabled()) return;
  const base = env.gnomepayBaseUrl();
  const token = env.gnomepayServiceToken();
  if (!base || !token) return;

  try {
    const u = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        discordId: true,
        minecraftLink: { select: { uuid: true, playerName: true, status: true, linkedAt: true } },
        ledgerAccount: { select: { balance: true } },
      },
    });
    if (!u?.discordId) return;

    await fetch(base.replace(/\/+$/, "") + "/api/sites/link", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        siteUserId: u.id,
        discordId: u.discordId,
        mcUuid: u.minecraftLink?.uuid ?? null,
        mcName: u.minecraftLink?.playerName ?? null,
        linkStatus: u.minecraftLink?.status ?? null,
        mcLinkedAt: u.minecraftLink?.linkedAt?.toISOString() ?? null,
        walletBalance: toMoneyString(u.ledgerAccount?.balance?.toString() ?? "0"),
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    // fail-open: GnomePay being down must never break linking
  }
}
