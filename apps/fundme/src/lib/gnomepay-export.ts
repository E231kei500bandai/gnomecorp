import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { toMoneyString } from "@/lib/money";

/**
 * Read-only identity + balance export consumed by the GnomePay coordinator for
 * cross-site identity unification and the unified balance view. This NEVER
 * mutates anything; it is a pure projection over existing rows.
 */

export interface GnomePayExportItem {
  siteUserId: string;
  discordId: string | null;
  mcUuid: string | null;
  mcName: string | null;
  linkStatus: string | null; // "ACTIVE" | "REVOKED" | null
  walletBalance: string; // canonical 2dp string; "0.00" when no ledger account yet
  mcLinkedAt: string | null; // ISO time the MC link was made on this site (provenance)
}

export interface GnomePayExportPage {
  items: GnomePayExportItem[];
  nextCursor: string | null;
}

const MAX_LIMIT = 500;

export async function buildGnomePayExportPage(
  cursor: string | null,
  limit: number,
): Promise<GnomePayExportPage> {
  const take = Math.min(Math.max(Math.trunc(limit) || 0, 1), MAX_LIMIT);
  const rows = await prisma.user.findMany({
    take: take + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    orderBy: { id: "asc" },
    select: {
      id: true,
      discordId: true,
      minecraftLink: { select: { uuid: true, playerName: true, status: true, linkedAt: true } },
      ledgerAccount: { select: { balance: true } },
    },
  });
  const hasMore = rows.length > take;
  const page = hasMore ? rows.slice(0, take) : rows;
  const items: GnomePayExportItem[] = page.map((u) => ({
    siteUserId: u.id,
    discordId: u.discordId,
    mcUuid: u.minecraftLink?.uuid ?? null,
    mcName: u.minecraftLink?.playerName ?? null,
    linkStatus: u.minecraftLink?.status ?? null,
    walletBalance: toMoneyString(u.ledgerAccount?.balance?.toString() ?? "0"),
    mcLinkedAt: u.minecraftLink?.linkedAt?.toISOString() ?? null,
  }));
  return {
    items,
    nextCursor: hasMore && page.length > 0 ? page[page.length - 1].id : null,
  };
}
