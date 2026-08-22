import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Decimal, toMoneyString } from "@/lib/money";
import { fetchSiteUserBalance } from "@/lib/sites/export-client";
import { getAccountFunding } from "@/lib/ads/accounts";
import type { SiteKey } from "@/lib/env";

/**
 * Read-only unified balances for a logged-in GnomePay user. Resolves their
 * canonical Identity by discordId (built by the unify backfill) and returns the
 * per-site wallet balances + total from the SiteLink mirror. No DCAPI calls and
 * no writes - GnomePay does not custody these funds.
 */

export interface UnifiedSiteBalance {
  site: string;
  linkedOnSite: boolean;
  balance: string;
  balanceUpdatedAt: Date | null;
  stale: boolean; // true when the live read failed and we're showing the cached value
}

export interface UnifiedBalances {
  linked: boolean; // has a canonical MC link
  mcUuid: string | null;
  mcName: string | null;
  linkStatus: string | null;
  sites: UnifiedSiteBalance[];
  /** GnomeBeacon advertiser credit that is available (not committed to a campaign). */
  beaconCredit: string;
  /** GnomeBeacon credit locked in funded campaigns (still the user's money). */
  beaconLocked: string;
  /** Whether an ad account exists at all (drives showing the GnomeBeacon row). */
  hasBeaconAccount: boolean;
  total: string;
}

const EMPTY: UnifiedBalances = {
  linked: false,
  mcUuid: null,
  mcName: null,
  linkStatus: null,
  sites: [],
  beaconCredit: "0.00",
  beaconLocked: "0.00",
  hasBeaconAccount: false,
  total: "0.00",
};

export async function getUnifiedBalancesForUser(userId: string): Promise<UnifiedBalances> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { discordId: true } });
  if (!user?.discordId) return EMPTY;

  const identity = await prisma.identity.findUnique({
    where: { discordId: user.discordId },
    include: { siteLinks: { orderBy: { site: "asc" } } },
  });
  if (!identity) return EMPTY;

  // Live-on-read: fetch each site's CURRENT balance now (in parallel). Fall back
  // to the last cached value (marked stale) only when a site doesn't answer, and
  // write successful reads back to the cache so that fallback stays warm.
  const sites: UnifiedSiteBalance[] = await Promise.all(
    identity.siteLinks.map(async (s) => {
      const live = await fetchSiteUserBalance(s.site as SiteKey, s.siteUserId);
      if (live !== null) {
        const balance = toMoneyString(live);
        if (s.cachedBalance?.toString() !== balance) {
          await prisma.siteLink
            .update({ where: { id: s.id }, data: { cachedBalance: balance, balanceUpdatedAt: new Date() } })
            .catch(() => {});
        }
        return { site: s.site, linkedOnSite: s.linkedOnSite, balance, balanceUpdatedAt: new Date(), stale: false };
      }
      return {
        site: s.site,
        linkedOnSite: s.linkedOnSite,
        balance: toMoneyString(s.cachedBalance?.toString() ?? "0"),
        balanceUpdatedAt: s.balanceUpdatedAt,
        stale: true,
      };
    }),
  );
  // Ad credit, shown alongside the site wallets: the available (uncommitted) part
  // plus the part locked in funded campaigns. Locked money is still the user's, so
  // it counts toward the total; hiding it made balances "vanish" into campaigns.
  // Clamp available at zero: a negative only happens on an over-committed account
  // (an admin anomaly), and a negative wallet figure would be nonsense here.
  const ad = await prisma.adAccount.findUnique({ where: { identityId: identity.id }, select: { id: true } });
  const funding = ad ? await getAccountFunding(ad.id) : null;
  const rawBeacon = funding ? funding.available : new Decimal(0);
  const beaconAvailable = rawBeacon.lt(0) ? new Decimal(0) : rawBeacon;
  const beaconLocked = funding ? funding.locked : new Decimal(0);
  const siteTotal = sites.reduce<Decimal>((acc, s) => acc.plus(s.balance), new Decimal(0));

  return {
    linked: identity.mcUuid != null,
    mcUuid: identity.mcUuid,
    mcName: identity.mcName,
    linkStatus: identity.linkStatus,
    sites,
    beaconCredit: toMoneyString(beaconAvailable),
    beaconLocked: toMoneyString(beaconLocked),
    hasBeaconAccount: ad != null,
    total: toMoneyString(siteTotal.plus(beaconAvailable).plus(beaconLocked)),
  };
}

export interface CanonicalLink {
  found: boolean; // has a canonical MC link
  mcUuid: string | null;
  mcName: string | null;
  linkStatus: string | null;
  sites: { site: string; linkedOnSite: boolean }[];
}

/**
 * The canonical MC link for a Discord account (for a site to offer one-click
 * reuse on its link page, or to detect a conflict). `sites` lists where this
 * identity is already present and whether it is linked there.
 */
export async function resolveCanonicalLink(discordId: string): Promise<CanonicalLink> {
  const identity = await prisma.identity.findUnique({
    where: { discordId },
    include: { siteLinks: { orderBy: { site: "asc" } } },
  });
  if (!identity) {
    return { found: false, mcUuid: null, mcName: null, linkStatus: null, sites: [] };
  }
  return {
    found: identity.mcUuid != null,
    mcUuid: identity.mcUuid,
    mcName: identity.mcName,
    linkStatus: identity.linkStatus,
    sites: identity.siteLinks.map((s) => ({ site: s.site, linkedOnSite: s.linkedOnSite })),
  };
}
