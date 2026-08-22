import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { money, toMoneyString, type Money } from "@/lib/money";
import { DESK_SPEC } from "./measures";
import type { WhisperWindow } from "./window";

/**
 * Everything known about one traded item, in one place.
 *
 * The Trade page could show that Lapis Block cost 160,887.80 and could not answer
 * the next question anyone asks, which is where it went. That needed four separate
 * surfaces and a SQL client. This is the page the estate did not have.
 */

const S = (d: Money) => toMoneyString(d);

export interface ItemDay {
  day: string;
  bought: number; // magnitude
  sold: number;
}

export interface ItemParty {
  name: string;
  paid: string; // what we paid them, positive
  received: string; // what they paid us, positive
  units: number;
  txns: number;
  lastSeen: Date | null;
}

export interface ItemDetail {
  itemName: string;
  /** Per book, so our own signs are never merged with buying at someone else's. */
  books: {
    key: string;
    label: string;
    soldQty: number;
    soldRevenue: string;
    boughtQty: number;
    boughtSpend: string;
    cash: string;
    avgSale: string | null;
    avgBuy: string | null;
  }[];
  days: ItemDay[];
  suppliers: ItemParty[];
  buyers: ItemParty[];
  market: { day: string; vwap: string | null; bestBuy: string | null; bestSell: string | null; syncedAt: Date } | null;
  totals: { boughtSpend: string; soldRevenue: string; cash: string; boughtQty: number; soldQty: number };
}

export async function getItemDetail(itemName: string, w: WhisperWindow): Promise<ItemDetail | null> {
  const within = { gte: w.start, lt: w.end };
  const base = { itemName, settledAt: within, tradeKind: { not: null } } as const;

  const [any, byKind, dayRows, partyRows, market] = await Promise.all([
    prisma.whisperTxn.findFirst({ where: { itemName }, select: { itemName: true } }),
    prisma.whisperTxn.groupBy({ by: ["tradeKind"], where: base, _sum: { amount: true, qty: true }, _count: { _all: true } }),
    prisma.$queryRaw<{ day: string; kind: string; total: string }[]>`
      SELECT to_char("settledAt", 'YYYY-MM-DD') AS day, "tradeKind" AS kind, SUM(ABS(amount))::text AS total
      FROM "WhisperTxn"
      WHERE "itemName" = ${itemName} AND "tradeKind" IS NOT NULL
        AND "settledAt" >= ${w.start} AND "settledAt" < ${w.end}
      GROUP BY 1, 2`,
    prisma.$queryRaw<{ name: string; paid: string; received: string; units: number; txns: number; last_seen: Date }[]>`
      SELECT counterparty AS name,
             COALESCE(SUM(-amount) FILTER (WHERE amount < 0), 0)::numeric(18,2)::text AS paid,
             COALESCE(SUM(amount)  FILTER (WHERE amount > 0), 0)::numeric(18,2)::text AS received,
             COALESCE(SUM(qty), 0)::int AS units,
             COUNT(*)::int AS txns,
             MAX("settledAt") AS last_seen
      FROM "WhisperTxn"
      WHERE "itemName" = ${itemName} AND counterparty IS NOT NULL
        AND "settledAt" >= ${w.start} AND "settledAt" < ${w.end}
      GROUP BY 1`,
    // The market mirror keys on the raw memo item name and covers only the items the
    // 6-hourly sync reached, so a miss here is ordinary and renders as absent.
    prisma.whisperMarketDay.findFirst({ where: { itemKey: itemName }, orderBy: { day: "desc" } }),
  ]);

  if (!any) return null;

  const sum = (kind: string) => byKind.find((k) => k.tradeKind === kind);
  const books = DESK_SPEC.map((spec) => {
    const sell = sum(spec.sell);
    const buy = sum(spec.buy);
    const soldRevenue = money((sell?._sum.amount ?? 0).toString()).abs();
    const boughtSpend = money((buy?._sum.amount ?? 0).toString()).abs();
    const soldQty = sell?._sum.qty ?? 0;
    const boughtQty = buy?._sum.qty ?? 0;
    return {
      key: spec.key,
      label: spec.label,
      soldQty,
      soldRevenue: S(soldRevenue),
      boughtQty,
      boughtSpend: S(boughtSpend),
      cash: S(soldRevenue.minus(boughtSpend)),
      avgSale: soldQty > 0 ? soldRevenue.div(soldQty).toDecimalPlaces(4).toString() : null,
      avgBuy: boughtQty > 0 ? boughtSpend.div(boughtQty).toDecimalPlaces(4).toString() : null,
    };
  });

  const SELL_KINDS = new Set<string>(DESK_SPEC.map((d) => d.sell));
  const boughtByDay = new Map<string, number>();
  const soldByDay = new Map<string, number>();
  for (const r of dayRows) {
    const target = SELL_KINDS.has(r.kind) ? soldByDay : boughtByDay;
    target.set(r.day, (target.get(r.day) ?? 0) + Number(r.total));
  }

  const parties = partyRows.map((p) => ({
    name: p.name,
    paid: S(money(p.paid)),
    received: S(money(p.received)),
    units: p.units,
    txns: p.txns,
    lastSeen: p.last_seen,
  }));

  let boughtSpend = money(0);
  let soldRevenue = money(0);
  let boughtQty = 0;
  let soldQty = 0;
  for (const b of books) {
    boughtSpend = boughtSpend.plus(money(b.boughtSpend));
    soldRevenue = soldRevenue.plus(money(b.soldRevenue));
    boughtQty += b.boughtQty;
    soldQty += b.soldQty;
  }

  return {
    itemName,
    books,
    days: w.days.map((day) => ({ day, bought: boughtByDay.get(day) ?? 0, sold: soldByDay.get(day) ?? 0 })),
    suppliers: parties.filter((p) => Number(p.paid) > 0).sort((a, b) => Number(b.paid) - Number(a.paid)),
    buyers: parties.filter((p) => Number(p.received) > 0).sort((a, b) => Number(b.received) - Number(a.received)),
    market: market
      ? {
          day: market.day,
          vwap: market.avgUnitPrice?.toString() ?? null,
          bestBuy: market.bestBuy?.toString() ?? null,
          bestSell: market.bestSell?.toString() ?? null,
          syncedAt: market.syncedAt,
        }
      : null,
    totals: { boughtSpend: S(boughtSpend), soldRevenue: S(soldRevenue), cash: S(soldRevenue.minus(boughtSpend)), boughtQty, soldQty },
  };
}
