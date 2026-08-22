import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { money, toMoneyString } from "@/lib/money";
import { facetConditions, type Facets } from "./facets";
import type { WhisperWindow } from "./window";

/**
 * The board: every item that traded in the window UNION every item with a sign in any
 * state.
 *
 * That union is the whole point. Until now the trade table was fills-only and the shop
 * list was signs-only, with nothing joining them, so the two most expensive states in
 * the goods business were both invisible:
 *
 *   - a sign posted and taking no fills is a dead sign, and it never appeared in a
 *     trade table because it produced no rows;
 *   - fills with no sign behind them are a bleed, and they never appeared in a shop
 *     list because there was no listing.
 *
 * The default order is net cash out on dormant items, descending, because that is the
 * row that costs money while nobody is looking at it.
 */

const MAX_ROWS = 400;

export type BoardSort = "dormantCost" | "net" | "gross" | "units" | "item" | "lastTraded" | "cover";
export const BOARD_SORTS: readonly BoardSort[] = [
  "dormantCost",
  "net",
  "gross",
  "units",
  "item",
  "lastTraded",
  "cover",
];

export interface BoardRow {
  itemKey: string;
  itemName: string | null;
  sector: string | null;
  /** Signs carrying this item, and how many post each side. A sign with a "0.00" buy
   *  price has a DISABLED buy side upstream, not a free item. */
  signs: number;
  buySide: number;
  sellSide: number;
  flags: string[];
  postedBuyLo: string | null;
  postedBuyHi: string | null;
  postedSellLo: string | null;
  postedSellHi: string | null;
  /** Units sitting on signs. Sign stock, NEVER inventory: the estate holds goods this
   *  feed cannot see, and calling it inventory would invent a cost basis. */
  signStock: number | null;
  stockAt: Date | null;
  unitsIn: number;
  unitsOut: number;
  rungsFired: number;
  fills: number;
  cash: string;
  lastTradedAt: Date | null;
  daysSinceTrade: number | null;
  /** Days of cover at the window's own outflow rate. Null when nothing sold, where a
   *  cover figure would be infinity dressed as a number. */
  daysOfCover: string | null;
  /** True when a sign exists and nothing filled in the window. */
  dormant: boolean;
  /** True when fills exist and no sign carries the item. */
  unlisted: boolean;
  marketSeenAt: Date | null;
}

export interface BoardPage {
  rows: BoardRow[];
  total: number;
  counts: { traded: number; listed: number; dormant: number; unlisted: number };
  /** The latest sign observation the page was built from, so a stale registry is a
   *  visible fact rather than a set of quietly old numbers. */
  signsAsOf: Date | null;
  signDay: string | null;
}

const S = (v: unknown) => toMoneyString(money(String(v ?? 0)));

interface RawBoardRow {
  itemKey: string;
  itemName: string | null;
  sector: string | null;
  signs: number;
  buySide: number;
  sellSide: number;
  offMarket: number;
  passedOver: number;
  passedOverSell: number;
  buySuppressed: number;
  inactive: number;
  postedBuyLo: string | null;
  postedBuyHi: string | null;
  postedSellLo: string | null;
  postedSellHi: string | null;
  signStock: number | null;
  stockAt: Date | null;
  unitsIn: number | null;
  unitsOut: number | null;
  rungsFired: number;
  fills: number;
  cash: string | null;
  lastTradedAt: Date | null;
  marketSeenAt: Date | null;
}

/**
 * One statement, not a fills query plus a signs query merged in TypeScript.
 *
 * A JS merge would need both full sets in memory and would silently drop whichever
 * side a paging cap cut first, which is exactly the asymmetry this row set exists to
 * remove.
 */
export async function getBoard(
  w: WhisperWindow,
  f: Facets,
  opts: { sort?: string; dir?: string; limit?: number } = {},
): Promise<BoardPage> {
  const sort = (BOARD_SORTS as readonly string[]).includes(opts.sort ?? "") ? (opts.sort as BoardSort) : "dormantCost";
  const dir = opts.dir === "asc" ? "ASC" : "DESC";
  const limit = Math.min(MAX_ROWS, Math.max(1, opts.limit ?? 100));

  // The sign snapshot is the LATEST day we hold, not today: a worker that has not run
  // yet would otherwise empty the whole listed side rather than showing yesterday with
  // an as-of.
  const [latest] = await prisma.$queryRaw<{ day: string | null }[]>`
    SELECT MAX("day") AS day FROM "WhisperSignDay"
  `;
  const signDay = latest?.day ?? null;

  const where = [
    Prisma.sql`t."settledAt" >= ${w.start}`,
    Prisma.sql`t."settledAt" < ${w.end}`,
    Prisma.sql`t."tradeKind" IS NOT NULL`,
    Prisma.sql`t."itemName" IS NOT NULL`,
    ...facetConditions(f),
  ];

  const orderBy = Prisma.raw(
    {
      // Cash bled on items that have a sign and took no fills, worst first. Items that
      // did trade sort after, so the top of the page is always the quiet expensive
      // ones.
      dormantCost: `CASE WHEN COALESCE(fl.fills, 0) = 0 AND sg.signs > 0 THEN 1 ELSE 0 END DESC, ABS(COALESCE(fl.cash, 0))`,
      net: `COALESCE(fl.cash, 0)`,
      gross: `ABS(COALESCE(fl.cash, 0))`,
      units: `COALESCE(fl."unitsOut", 0)`,
      item: `COALESCE(sg."itemName", fl."itemKey")`,
      lastTraded: `fl."lastTradedAt"`,
      cover: `CASE WHEN COALESCE(fl."unitsOut", 0) > 0 THEN COALESCE(sg."signStock", 0)::numeric / fl."unitsOut" END`,
    }[sort],
  );

  const rows = await prisma.$queryRaw<RawBoardRow[]>(Prisma.sql`
    WITH fills AS (
      SELECT t."itemName" AS "itemKey",
             SUM(t."amount")::numeric(18,2) AS cash,
             COALESCE(SUM(t."qty") FILTER (WHERE t."tradeKind" IN ('SHOP_INTAKE','PROCUREMENT')), 0)::int AS "unitsIn",
             COALESCE(SUM(t."qty") FILTER (WHERE t."tradeKind" IN ('SHOP_SALE','LIQUIDATION')), 0)::int AS "unitsOut",
             COUNT(DISTINCT t."unitPrice")::int AS "rungsFired",
             COUNT(*)::int AS fills,
             MAX(t."settledAt") AS "lastTradedAt"
      FROM "WhisperTxn" t
      WHERE ${Prisma.join(where, " AND ")}
      GROUP BY 1
    ),
    signs AS (
      SELECT s."itemKey",
             MIN(s."itemName") AS "itemName",
             COUNT(*)::int AS signs,
             -- "0.00" is a DISABLED buy side upstream, so it does not count as posting
             -- one. Counting it would report a dead sign as a live buyer.
             COUNT(*) FILTER (WHERE s."buyPrice" IS NOT NULL AND s."buyPrice" > 0)::int AS "buySide",
             COUNT(*) FILTER (WHERE s."sellPrice" IS NOT NULL AND s."sellPrice" > 0)::int AS "sellSide",
             COUNT(*) FILTER (WHERE s."offMarket")::int AS "offMarket",
             COUNT(*) FILTER (WHERE s."passedOver")::int AS "passedOver",
             COUNT(*) FILTER (WHERE s."passedOverSell")::int AS "passedOverSell",
             COUNT(*) FILTER (WHERE s."buySuppressed")::int AS "buySuppressed",
             COUNT(*) FILTER (WHERE NOT s."active")::int AS inactive,
             MIN(s."buyPrice") FILTER (WHERE s."buyPrice" > 0)::text AS "postedBuyLo",
             MAX(s."buyPrice") FILTER (WHERE s."buyPrice" > 0)::text AS "postedBuyHi",
             MIN(s."sellPrice") FILTER (WHERE s."sellPrice" > 0)::text AS "postedSellLo",
             MAX(s."sellPrice") FILTER (WHERE s."sellPrice" > 0)::text AS "postedSellHi",
             SUM(s."currentStock")::int AS "signStock",
             MAX(s."stockAt") AS "stockAt"
      FROM "WhisperSignDay" s
      WHERE s."day" = ${signDay ?? ""} AND s."itemKey" IS NOT NULL
      GROUP BY 1
    )
    SELECT COALESCE(fl."itemKey", sg."itemKey") AS "itemKey",
           COALESCE(sg."itemName", i."itemName", fl."itemKey") AS "itemName",
           i."sector",
           COALESCE(sg.signs, 0) AS signs,
           COALESCE(sg."buySide", 0) AS "buySide",
           COALESCE(sg."sellSide", 0) AS "sellSide",
           COALESCE(sg."offMarket", 0) AS "offMarket",
           COALESCE(sg."passedOver", 0) AS "passedOver",
           COALESCE(sg."passedOverSell", 0) AS "passedOverSell",
           COALESCE(sg."buySuppressed", 0) AS "buySuppressed",
           COALESCE(sg.inactive, 0) AS inactive,
           sg."postedBuyLo", sg."postedBuyHi", sg."postedSellLo", sg."postedSellHi",
           sg."signStock", sg."stockAt",
           fl."unitsIn", fl."unitsOut",
           COALESCE(fl."rungsFired", 0) AS "rungsFired",
           COALESCE(fl.fills, 0) AS fills,
           fl.cash::text AS cash,
           fl."lastTradedAt",
           i."marketSeenAt"
    FROM fills fl
    FULL OUTER JOIN signs sg ON sg."itemKey" = fl."itemKey"
    LEFT JOIN "WhisperItem" i ON i."itemKey" = COALESCE(fl."itemKey", sg."itemKey")
    ORDER BY ${orderBy} ${Prisma.raw(dir)} NULLS LAST
    LIMIT ${limit}
  `);

  const [totals] = await prisma.$queryRaw<
    { total: number; traded: number; listed: number; dormant: number; unlisted: number }[]
  >(Prisma.sql`
    WITH fills AS (
      SELECT DISTINCT t."itemName" AS "itemKey" FROM "WhisperTxn" t WHERE ${Prisma.join(where, " AND ")}
    ),
    signs AS (
      SELECT DISTINCT s."itemKey" FROM "WhisperSignDay" s WHERE s."day" = ${signDay ?? ""} AND s."itemKey" IS NOT NULL
    )
    SELECT COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE fl."itemKey" IS NOT NULL)::int AS traded,
           COUNT(*) FILTER (WHERE sg."itemKey" IS NOT NULL)::int AS listed,
           COUNT(*) FILTER (WHERE fl."itemKey" IS NULL AND sg."itemKey" IS NOT NULL)::int AS dormant,
           COUNT(*) FILTER (WHERE fl."itemKey" IS NOT NULL AND sg."itemKey" IS NULL)::int AS unlisted
    FROM fills fl FULL OUTER JOIN signs sg ON sg."itemKey" = fl."itemKey"
  `);

  const [asOf] = signDay
    ? await prisma.$queryRaw<{ at: Date | null }[]>(
        Prisma.sql`SELECT MAX("observedAt") AS at FROM "WhisperSignDay" WHERE "day" = ${signDay}`,
      )
    : [{ at: null }];

  const now = Date.now();
  return {
    signDay,
    signsAsOf: asOf?.at ?? null,
    total: totals?.total ?? 0,
    counts: {
      traded: totals?.traded ?? 0,
      listed: totals?.listed ?? 0,
      dormant: totals?.dormant ?? 0,
      unlisted: totals?.unlisted ?? 0,
    },
    rows: rows.map((r) => {
      const unitsOut = r.unitsOut ?? 0;
      const fills = r.fills ?? 0;
      return {
        itemKey: r.itemKey,
        itemName: r.itemName,
        sector: r.sector,
        signs: r.signs,
        buySide: r.buySide,
        sellSide: r.sellSide,
        flags: buildFlags(r),
        postedBuyLo: r.postedBuyLo,
        postedBuyHi: r.postedBuyHi,
        postedSellLo: r.postedSellLo,
        postedSellHi: r.postedSellHi,
        signStock: r.signStock,
        stockAt: r.stockAt,
        unitsIn: r.unitsIn ?? 0,
        unitsOut,
        rungsFired: r.rungsFired,
        fills,
        cash: S(r.cash),
        lastTradedAt: r.lastTradedAt,
        daysSinceTrade: r.lastTradedAt ? Math.floor((now - r.lastTradedAt.getTime()) / 86_400_000) : null,
        // Cover at the window's own outflow rate. Null when nothing sold, because a
        // cover figure over a zero rate is infinity wearing a number's clothes.
        daysOfCover:
          r.signStock != null && unitsOut > 0
            ? ((r.signStock / unitsOut) * daysIn(w)).toFixed(1)
            : null,
        dormant: fills === 0 && r.signs > 0,
        unlisted: fills > 0 && r.signs === 0,
        marketSeenAt: r.marketSeenAt,
      };
    }),
  };
}

const daysIn = (w: WhisperWindow) => Math.max(1, w.elapsedDays);

/** Upstream's own verdicts, surfaced as pills. Each is computed by GnomeStats against
 *  the whole market and cannot be reconstructed from our side. */
function buildFlags(r: RawBoardRow): string[] {
  const out: string[] = [];
  if (r.passedOver > 0) out.push("passed over");
  if (r.passedOverSell > 0) out.push("sell passed over");
  if (r.buySuppressed > 0) out.push("buy suppressed");
  if (r.offMarket > 0) out.push("off market");
  if (r.inactive > 0) out.push("inactive");
  if (r.signs > 0 && r.buySide === 0) out.push("buy side disabled");
  if (r.signs > 0 && r.sellSide === 0) out.push("sell side disabled");
  return out;
}

// --- the rung timeline ---------------------------------------------------------------

export interface Rung {
  unitPrice: string;
  tradeKind: string;
  units: number;
  fills: number;
  cash: string;
  firstAt: Date;
  lastAt: Date;
}

/**
 * Every realized rung on one item: each distinct unit price that actually filled, with
 * the span it filled over.
 *
 * This is the operating history of a price ladder as one object. A rung that ran for
 * three weeks and one that fired once on a single afternoon are the difference between
 * a standing price and a repricing, and no quantile over unit prices can tell them
 * apart: 284 of 379 traded items carry exactly one distinct unit price, so a p50 and a
 * p90 over that set are the same number pretending to be a distribution.
 */
export async function getRungs(w: WhisperWindow, itemKey: string): Promise<Rung[]> {
  return prisma.$queryRaw<Rung[]>(Prisma.sql`
    SELECT t."unitPrice"::text AS "unitPrice",
           t."tradeKind",
           COALESCE(SUM(t."qty"), 0)::int AS units,
           COUNT(*)::int AS fills,
           SUM(t."amount")::numeric(18,2)::text AS cash,
           MIN(t."settledAt") AS "firstAt",
           MAX(t."settledAt") AS "lastAt"
    FROM "WhisperTxn" t
    WHERE t."itemName" = ${itemKey}
      AND t."tradeKind" IS NOT NULL
      AND t."unitPrice" IS NOT NULL
      AND t."settledAt" >= ${w.start}
      AND t."settledAt" < ${w.end}
    GROUP BY t."unitPrice", t."tradeKind"
    ORDER BY t."unitPrice" DESC
  `);
}

// --- per-sign revenue attribution -----------------------------------------------------

export interface SignAttribution {
  shopId: string;
  world: string | null;
  x: number | null;
  y: number | null;
  z: number | null;
  buyPrice: string | null;
  sellPrice: string | null;
  currentStock: number | null;
  /** Cash attributable to this sign because its posted rung is the only one matching
   *  the fill price. */
  attributed: string;
  fills: number;
}

export interface SignAttributionResult {
  signs: SignAttribution[];
  /** Cash whose fill price matches SEVERAL of our signs. It belongs to one of them and
   *  the feed cannot say which, so it is stated separately rather than split. */
  ambiguous: string;
  ambiguousFills: number;
  /** Cash whose fill price matches NO posted rung on any of our signs, which is either
   *  a sign we no longer post or a price that changed since. */
  unmatched: string;
  unmatchedFills: number;
  total: string;
}

/**
 * Attribute an item's cash to the signs that could have produced it.
 *
 * The Treasury feed records a price and a quantity and never a shop id, so the only
 * available link is a ladder price match. That works when exactly one sign posts a
 * given rung and fails when several do, and the failure is stated rather than resolved
 * by splitting: a pro-rata allocation across matching signs would produce a per-sign
 * revenue figure nobody measured, which is the class of number this whole area exists
 * to avoid.
 */
export async function getSignAttribution(
  w: WhisperWindow,
  itemKey: string,
  signDay: string | null,
): Promise<SignAttributionResult> {
  const signs = signDay
    ? await prisma.whisperSignDay.findMany({
        where: { day: signDay, itemKey },
        select: { shopId: true, world: true, x: true, y: true, z: true, buyPrice: true, sellPrice: true, currentStock: true },
      })
    : [];

  const fills = await prisma.$queryRaw<{ unitPrice: string; tradeKind: string; cash: string; n: number }[]>(Prisma.sql`
    SELECT t."unitPrice"::text AS "unitPrice",
           t."tradeKind",
           SUM(t."amount")::numeric(18,2)::text AS cash,
           COUNT(*)::int AS n
    FROM "WhisperTxn" t
    WHERE t."itemName" = ${itemKey}
      AND t."tradeKind" IN ('SHOP_SALE', 'SHOP_INTAKE')
      AND t."unitPrice" IS NOT NULL
      AND t."settledAt" >= ${w.start}
      AND t."settledAt" < ${w.end}
    GROUP BY 1, 2
  `);

  const per = new Map<string, { cash: ReturnType<typeof money>; fills: number }>();
  let ambiguous = money(0);
  let ambiguousFills = 0;
  let unmatched = money(0);
  let unmatchedFills = 0;
  let total = money(0);

  const eq = (a: unknown, b: string) => a != null && Number(a) === Number(b);

  for (const fill of fills) {
    const cash = money(fill.cash);
    total = total.plus(cash);
    // A SHOP_SALE fills against a sign's SELL rung; a SHOP_INTAKE fills against its
    // BUY rung. Matching both sides against both prices would attribute a sale to a
    // sign that only buys.
    const matches = signs.filter((s) =>
      fill.tradeKind === "SHOP_SALE" ? eq(s.sellPrice, fill.unitPrice) : eq(s.buyPrice, fill.unitPrice),
    );
    if (matches.length === 1) {
      const k = matches[0].shopId;
      const cur = per.get(k) ?? { cash: money(0), fills: 0 };
      per.set(k, { cash: cur.cash.plus(cash), fills: cur.fills + fill.n });
    } else if (matches.length > 1) {
      ambiguous = ambiguous.plus(cash);
      ambiguousFills += fill.n;
    } else {
      unmatched = unmatched.plus(cash);
      unmatchedFills += fill.n;
    }
  }

  return {
    signs: signs
      .map((s) => ({
        shopId: s.shopId,
        world: s.world,
        x: s.x,
        y: s.y,
        z: s.z,
        buyPrice: s.buyPrice?.toString() ?? null,
        sellPrice: s.sellPrice?.toString() ?? null,
        currentStock: s.currentStock,
        attributed: toMoneyString(per.get(s.shopId)?.cash ?? money(0)),
        fills: per.get(s.shopId)?.fills ?? 0,
      }))
      .sort((a, b) => Math.abs(Number(b.attributed)) - Math.abs(Number(a.attributed))),
    ambiguous: toMoneyString(ambiguous),
    ambiguousFills,
    unmatched: toMoneyString(unmatched),
    unmatchedFills,
    total: toMoneyString(total),
  };
}
