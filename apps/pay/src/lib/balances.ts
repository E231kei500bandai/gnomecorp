import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { fetchAllSiteExport } from "@/lib/sites/export-client";

/**
 * Bulk balance sync: re-pull every wired site's export and write the mirror.
 *
 * The unified view reads balances LIVE per user (see getUnifiedBalancesForUser),
 * so this is a maintenance utility - it warms the fallback cache for ALL users
 * at once (e.g. from a script, or a future cron). Fail-open per site: a site
 * that errors keeps its last cached value.
 */
export async function refreshAllBalances(): Promise<number> {
  let updated = 0;
  for (const site of env.configuredSites()) {
    try {
      const items = await fetchAllSiteExport(site);
      for (const it of items) {
        const r = await prisma.siteLink.updateMany({
          where: { site, siteUserId: it.siteUserId },
          data: { cachedBalance: it.walletBalance, balanceUpdatedAt: new Date() },
        });
        updated += r.count;
      }
    } catch (e) {
      console.error(`[balances] refresh ${site} failed (keeping cached):`, e);
    }
  }
  return updated;
}
