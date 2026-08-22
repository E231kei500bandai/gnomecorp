import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { env } from "@/lib/env";
import { money, toMoneyString, type Money } from "@/lib/money";
import type { WhisperWindow } from "./window";
import {
  DESK_SPEC,
  NON_COUNTERPARTY_CLASSES,
  NON_OPERATING_SUBCLASSES,
  REVENUE_CLASSES,
  SPEND_CLASSES,
  classifyAccountType,
  publisherCostRows,
} from "./measures";

/** Day key of a bound, for the string-keyed day tables (AdStatDay.day,
 *  PublisherEarning.dayKey, WhisperSiteDay.day). The window end is exclusive and
 *  always lands on a UTC midnight, so `day < endDay` is the matching bound. */
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Read-side aggregation for the /admin/whisper surfaces. Everything reads the
 * local Whisper* mirrors plus the ads rollups already in this DB; the only
 * network call in this file is the optional live shop listing (fail-open).
 *
 * Entity model: each registry account is an entity, plus GnomeBeacon (ads
 * rollups). INTERNAL rows (estate-to-estate moves) never count toward revenue
 * or spend.
 *
 * The two money sites are deliberately NOT entities. Their fee revenue is 0.00
 * on 98 of 103 mirrored days because both sites are no-fee by design, and they
 * have no tracked spend at all, so a site row could only ever read 0.00 and
 * could never show a loss. They appear in the net position instead, where
 * balancesByType is real content.
 */

const S = (d: Money) => toMoneyString(d);
const num = (d: Money) => d.toNumber();

// --- Sync status (header strip on every whisper page) --------------------------

export interface WhisperJobStatus {
  name: string;
  ok: boolean;
  /** Written on failures too, so it is not a freshness signal on its own. */
  lastFinishedAt: Date | null;
  /** Last run that finished ok. This is what "fresh" means. */
  lastSuccessAt: Date | null;
  /** The job ran but its gate was off, so it did no work and moved no data. */
  skipped: boolean;
  lastError: string | null;
}

export interface WhisperStatus {
  enabled: boolean;
  accounts: { label: string; kind: string; balance: string | null; balanceAt: Date | null; txns: number }[];
  jobs: WhisperJobStatus[];
  siteDays: { site: string; days: number; latest: string | null }[];
  /** Oldest successful sync across the whisper jobs, or null when any has never
   *  succeeded. Every whisper page reads this to stamp its own staleness. */
  freshAt: Date | null;
  stale: boolean;
}

/** A job that never succeeded, failed last, or skipped its work is not fresh. */
const STALE_AFTER_MS = 8 * 60 * 60 * 1000; // the slowest whisper job runs every 6h

export async function getWhisperStatus(): Promise<WhisperStatus> {
  const [accounts, txnCounts, jobs, siteDays] = await Promise.all([
    prisma.whisperAccount.findMany({ orderBy: { label: "asc" } }),
    prisma.whisperTxn.groupBy({ by: ["accountId"], _count: { _all: true } }),
    prisma.jobRun.findMany({ where: { name: { startsWith: "whisper" } }, orderBy: { name: "asc" } }),
    prisma.whisperSiteDay.groupBy({ by: ["site"], _count: { _all: true }, _max: { day: true } }),
  ]);
  const countByAccount = new Map(txnCounts.map((c) => [c.accountId, c._count._all]));

  // Each sync returns { skipped: true } when its gate is off, and the heartbeat stores
  // that as ok. Without reading lastResult, a whisper area with WHISPER_ENABLED unset
  // reported four green jobs while nothing had synced at all.
  const jobRows: WhisperJobStatus[] = jobs.map((j) => {
    const result = j.lastResult as { skipped?: boolean } | null;
    return {
      name: j.name,
      ok: j.ok,
      lastFinishedAt: j.lastFinishedAt,
      lastSuccessAt: j.lastSuccessAt,
      skipped: result?.skipped === true,
      lastError: j.lastError,
    };
  });

  let freshAt: Date | null = null;
  let stale = jobRows.length === 0;
  for (const j of jobRows) {
    if (!j.lastSuccessAt || j.skipped) {
      stale = true;
      continue;
    }
    if (freshAt === null || j.lastSuccessAt < freshAt) freshAt = j.lastSuccessAt;
  }
  if (freshAt !== null && Date.now() - freshAt.getTime() > STALE_AFTER_MS) stale = true;

  return {
    enabled: env.whisperEnabled(),
    accounts: accounts.map((a) => ({
      label: a.label,
      kind: a.kind,
      balance: a.cachedBalance ? S(money(a.cachedBalance.toString())) : null,
      balanceAt: a.balanceAt,
      txns: countByAccount.get(a.accountId) ?? 0,
    })),
    jobs: jobRows,
    siteDays: siteDays.map((s) => ({ site: s.site, days: s._count._all, latest: s._max.day })),
    freshAt,
    stale,
  };
}

// GnomeBeacon publisher cost now lives in measures.ts as a single measure, so the
// Beacon block and the per-publisher table cannot drift apart. It used to be written
// out twice here, with a third variant in ads/reconcile.ts.

// --- Entity series (overview) ---------------------------------------------------

export interface EntityMetrics {
  key: string;
  label: string;
  kind: "ACCOUNT" | "ADS";
  revenue: string;
  spend: string;
  profit: string;
  revenueSeries: number[]; // by day, aligned to the days[] axis
  profitSeries: number[];
}

export interface WhisperOverview {
  days: string[];
  entities: EntityMetrics[];
  totals: { revenue: string; spend: string; profit: string };
}

export async function getWhisperOverview(w: WhisperWindow): Promise<WhisperOverview> {
  const days = w.days;
  const startDay = dayOf(w.start);
  const endDay = dayOf(w.end);

  const [accounts, txnRows, adDays, pubDays] = await Promise.all([
    prisma.whisperAccount.findMany({ orderBy: { label: "asc" } }),
    prisma.$queryRaw<{ account_id: number; day: string; cls: string; sub: string | null; total: string }[]>`
      SELECT "accountId" AS account_id, to_char("settledAt", 'YYYY-MM-DD') AS day,
             class AS cls, "subclass" AS sub, SUM(amount)::text AS total
      FROM "WhisperTxn"
      WHERE "settledAt" >= ${w.start} AND "settledAt" < ${w.end}
      GROUP BY 1, 2, 3, 4
    `,
    prisma.adStatDay.groupBy({ by: ["day"], where: { day: { gte: startDay, lt: endDay } }, _sum: { spend: true } }),
    publisherCostRows(startDay, endDay, "day"),
  ]);

  const dayIndex = new Map(days.map((d, i) => [d, i]));
  const entities: EntityMetrics[] = [];

  const finish = (
    key: string,
    label: string,
    kind: EntityMetrics["kind"],
    revenueByDay: Map<string, Money>,
    spendByDay: Map<string, Money>,
  ) => {
    let revenue = money(0);
    let spend = money(0);
    const revenueSeries = new Array<number>(days.length).fill(0);
    const profitSeries = new Array<number>(days.length).fill(0);
    for (const d of days) {
      const i = dayIndex.get(d)!;
      const r = revenueByDay.get(d) ?? money(0);
      const s = spendByDay.get(d) ?? money(0);
      revenue = revenue.plus(r);
      spend = spend.plus(s);
      revenueSeries[i] = num(r);
      profitSeries[i] = num(r.minus(s));
    }
    entities.push({
      key,
      label,
      kind,
      revenue: S(revenue),
      spend: S(spend),
      profit: S(revenue.minus(spend)),
      revenueSeries,
      profitSeries,
    });
  };

  // Registry accounts: revenue classes credit, spend classes debit.
  for (const a of accounts) {
    const rev = new Map<string, Money>();
    const sp = new Map<string, Money>();
    for (const r of txnRows) {
      if (r.account_id !== a.accountId || !dayIndex.has(r.day)) continue;
      // A subclassed posting is a transfer that is not trading. Selling a plot or
      // taking a government auction payout is an asset disposal, not operating
      // revenue: 359,500.00 of it was 30.6 percent of TRANSFER_IN. Tax and fines
      // stay in spend, because they genuinely cost the estate money.
      if (NON_OPERATING_SUBCLASSES.has(r.sub ?? "")) continue;
      if ((REVENUE_CLASSES as readonly string[]).includes(r.cls)) rev.set(r.day, (rev.get(r.day) ?? money(0)).plus(money(r.total)));
      if ((SPEND_CLASSES as readonly string[]).includes(r.cls)) sp.set(r.day, (sp.get(r.day) ?? money(0)).plus(money(r.total).abs()));
    }
    finish(`acct:${a.accountId}`, a.label, "ACCOUNT", rev, sp);
  }

  // GnomeBeacon: advertiser spend is revenue, publisher share is the cost.
  {
    const rev = new Map<string, Money>();
    const sp = new Map<string, Money>();
    for (const r of adDays) if (dayIndex.has(r.day)) rev.set(r.day, money((r._sum.spend ?? 0).toString()));
    for (const r of pubDays) if (dayIndex.has(r.key)) sp.set(r.key, money(r.total));
    finish("ads:beacon", "GnomeBeacon", "ADS", rev, sp);
  }

  let revenue = money(0);
  let spend = money(0);
  for (const e of entities) {
    revenue = revenue.plus(money(e.revenue));
    spend = spend.plus(money(e.spend));
  }
  return {
    days,
    entities,
    totals: { revenue: S(revenue), spend: S(spend), profit: S(revenue.minus(spend)) },
  };
}

// --- Net position ---------------------------------------------------------------

export interface NetPosition {
  accounts: { label: string; balance: string | null; balanceAt: Date | null }[];
  // own/custodial/inFlight are null when the site has never synced, so the page can
  // say "not synced" instead of drawing a zero that reads as a real balance.
  // balanceAt is when the snapshot was actually observed, which is NOT the same as
  // the day it is filed under; a null means the row predates that being recorded.
  sites: {
    site: string;
    own: string | null;
    custodial: string | null;
    inFlight: string | null;
    asOfDay: string | null;
    balanceAt: Date | null;
  }[];
  beacon: { at: Date; float: string; advertiserCredit: string; publisherLiability: string; surplus: string } | null;
  totalOwn: string; // registry balances + site own capital + beacon surplus
  missing: string[]; // sources with no data, so totalOwn is visibly partial
  /** Site claim types in neither the own nor the custodial list. Counted in neither
   *  subtotal, same as before, but nameable now instead of silently dropped. */
  unmappedTypes: string[];
}

// The claim-type membership lists moved to measures.ts behind classifyAccountType.
const SITES = ["FUNDME", "STACK"] as const;

export async function getNetPosition(): Promise<NetPosition> {
  // Per-site latest rather than one mixed `take: 20`: a site that stalls more than 20
  // days behind the other would otherwise fall out of the page entirely.
  const [accounts, latestSiteDays, beacon] = await Promise.all([
    prisma.whisperAccount.findMany({ orderBy: { label: "asc" } }),
    Promise.all(
      SITES.map((site) => prisma.whisperSiteDay.findFirst({ where: { site }, orderBy: { day: "desc" } })),
    ),
    prisma.adReconcileSnapshot.findFirst({ orderBy: { at: "desc" } }),
  ]);

  let totalOwn = money(0);
  const missing: string[] = [];
  const unmappedTypes = new Set<string>();
  const accountRows = accounts.map((a) => {
    if (a.cachedBalance) totalOwn = totalOwn.plus(money(a.cachedBalance.toString()));
    else missing.push(a.label);
    return {
      label: a.label,
      balance: a.cachedBalance ? S(money(a.cachedBalance.toString())) : null,
      balanceAt: a.balanceAt,
    };
  });

  const sites: NetPosition["sites"] = [];
  SITES.forEach((site, i) => {
    const latest = latestSiteDays[i];
    if (!latest) {
      // Never synced. Zero-filling this into totalOwn asserted a balance we have not
      // observed; leave the cells empty and name the gap instead.
      missing.push(site);
      sites.push({ site, own: null, custodial: null, inFlight: null, asOfDay: null, balanceAt: null });
      return;
    }
    const balances = latest.balancesByType as Record<string, string>;
    let own = money(0);
    let custodial = money(0);
    // A claim type absent from both lists lands in UNMAPPED and is counted in
    // neither subtotal, which is what the two membership tests did implicitly. The
    // difference is that it is now nameable, so a new claim type on either site can
    // be surfaced rather than silently ceasing to be counted.
    for (const [type, bal] of Object.entries(balances)) {
      const bucket = classifyAccountType(type);
      if (bucket === "OWN") own = own.plus(money(bal));
      else if (bucket === "CUSTODIAL") custodial = custodial.plus(money(bal));
      else unmappedTypes.add(type);
    }
    totalOwn = totalOwn.plus(own);
    sites.push({
      site,
      own: S(own),
      custodial: S(custodial),
      inFlight: S(money(latest.inFlight.toString())),
      asOfDay: latest.day,
      balanceAt: latest.balanceAt,
    });
  });

  let beaconRow: NetPosition["beacon"] = null;
  if (beacon) {
    beaconRow = {
      at: beacon.at,
      float: S(money(beacon.float.toString())),
      advertiserCredit: S(money(beacon.advertiserCredit.toString())),
      publisherLiability: S(money(beacon.publisherLiability.toString())),
      surplus: S(money(beacon.surplus.toString())),
    };
    totalOwn = totalOwn.plus(money(beacon.surplus.toString()));
  } else {
    missing.push("GnomeBeacon");
  }

  return {
    accounts: accountRows,
    sites,
    beacon: beaconRow,
    totalOwn: S(totalOwn),
    missing,
    unmappedTypes: [...unmappedTypes].sort(),
  };
}

// --- Trade (goods) ----------------------------------------------------------------

export interface TradeItemRow {
  itemName: string;
  soldQty: number;
  soldRevenue: string;
  avgSalePrice: string | null;
  boughtQty: number;
  boughtSpend: string;
  avgBuyPrice: string | null;
  marketVwap: string | null; // latest market day VWAP
  marketBestBuy: string | null;
  marketBestSell: string | null;
  cash: string; // soldRevenue - boughtSpend over the window. NOT margin: there is no
  // cost basis in this system (goods also arrive by mining, farming and crafting, none
  // of which posts to the Treasury), so a window where stock was built reads negative.
}

/** One of the two goods businesses. Reporting them as a single number added our own
 *  shop trade to our buying at other people's shops and read as one large loss. */
export interface TradeDesk {
  key: "DESK" | "OFF_DESK";
  label: string;
  items: TradeItemRow[];
  totals: { soldRevenue: string; boughtSpend: string; cash: string };
  days: { day: string; sold: number; bought: number }[];
}

export interface TradeData {
  desks: TradeDesk[];
  /** ChestShop postings whose memo did not parse, so the side is unknown. They are in
   *  neither desk; surfaced so the two desks are visibly not the whole picture. */
  unparsed: { rows: number; gross: string };
  recent: {
    settledAt: Date;
    account: string;
    cls: string;
    tradeKind: string | null;
    itemName: string | null;
    qty: number | null;
    unitPrice: string | null;
    amount: string;
    counterparty: string | null;
  }[];
}

export async function getTradeData(w: WhisperWindow): Promise<TradeData> {
  const days = w.days;
  const within = { gte: w.start, lt: w.end };

  const [grouped, recentRows, accounts, dayRows, unparsedAgg] = await Promise.all([
    prisma.whisperTxn.groupBy({
      by: ["itemName", "tradeKind"],
      where: { tradeKind: { not: null }, itemName: { not: null }, settledAt: within },
      _sum: { amount: true, qty: true },
    }),
    prisma.whisperTxn.findMany({
      where: { class: { in: ["TRADE_SALE", "TRADE_BUY"] }, settledAt: within },
      // postingId is the tiebreak, not decoration. Most rows share their settledAt
      // with another row, so a take(50) on settledAt alone returns whichever 50 the
      // plan produced: the same query gave a different fifty after an unrelated
      // column was written. postingId order and settledAt order agree exactly, and
      // the pair is unique.
      orderBy: [{ settledAt: "desc" }, { postingId: "desc" }],
      take: 50,
    }),
    prisma.whisperAccount.findMany(),
    prisma.$queryRaw<{ day: string; kind: string; total: string }[]>`
      SELECT to_char("settledAt", 'YYYY-MM-DD') AS day, "tradeKind" AS kind, SUM(ABS(amount))::text AS total
      FROM "WhisperTxn"
      WHERE "tradeKind" IS NOT NULL AND "settledAt" >= ${w.start} AND "settledAt" < ${w.end}
      GROUP BY 1, 2
    `,
    prisma.whisperTxn.aggregate({
      where: { class: { in: ["TRADE_SALE", "TRADE_BUY"] }, tradeKind: null, settledAt: within },
      _count: { _all: true },
      _sum: { amount: true },
    }),
  ]);

  const itemNames = [...new Set(grouped.map((g) => g.itemName).filter((n): n is string => !!n))];
  const market = itemNames.length
    ? await prisma.whisperMarketDay.findMany({ where: { itemKey: { in: itemNames } }, orderBy: { day: "asc" } })
    : [];
  const latestMarket = new Map<string, (typeof market)[number]>();
  for (const m of market) latestMarket.set(m.itemKey, m); // day asc: last write wins

  const desks: TradeDesk[] = DESK_SPEC.map((spec) => {
    const byItem = new Map<string, TradeItemRow>();
    for (const g of grouped) {
      if (!g.itemName || (g.tradeKind !== spec.sell && g.tradeKind !== spec.buy)) continue;
      let row = byItem.get(g.itemName);
      if (!row) {
        const m = latestMarket.get(g.itemName);
        row = {
          itemName: g.itemName,
          soldQty: 0,
          soldRevenue: "0.00",
          avgSalePrice: null,
          boughtQty: 0,
          boughtSpend: "0.00",
          avgBuyPrice: null,
          marketVwap: m?.avgUnitPrice ? m.avgUnitPrice.toString() : null,
          marketBestBuy: m?.bestBuy ? m.bestBuy.toString() : null,
          marketBestSell: m?.bestSell ? m.bestSell.toString() : null,
          cash: "0.00",
        };
        byItem.set(g.itemName, row);
      }
      const total = money((g._sum.amount ?? 0).toString());
      const qty = g._sum.qty ?? 0;
      if (g.tradeKind === spec.sell) {
        row.soldQty += qty;
        row.soldRevenue = S(money(row.soldRevenue).plus(total.abs()));
        row.avgSalePrice = row.soldQty > 0 ? money(row.soldRevenue).div(row.soldQty).toDecimalPlaces(4).toString() : null;
      } else {
        row.boughtQty += qty;
        row.boughtSpend = S(money(row.boughtSpend).plus(total.abs()));
        row.avgBuyPrice = row.boughtQty > 0 ? money(row.boughtSpend).div(row.boughtQty).toDecimalPlaces(4).toString() : null;
      }
    }

    let soldRevenue = money(0);
    let boughtSpend = money(0);
    for (const row of byItem.values()) {
      row.cash = S(money(row.soldRevenue).minus(money(row.boughtSpend)));
      soldRevenue = soldRevenue.plus(money(row.soldRevenue));
      boughtSpend = boughtSpend.plus(money(row.boughtSpend));
    }

    const soldByDay = new Map<string, number>();
    const boughtByDay = new Map<string, number>();
    for (const r of dayRows) {
      if (r.kind === spec.sell) soldByDay.set(r.day, num(money(r.total)));
      else if (r.kind === spec.buy) boughtByDay.set(r.day, num(money(r.total)));
    }

    return {
      key: spec.key,
      label: spec.label,
      // Ties break on the item name. A money-only comparator leaves tied rows in the
      // Map's insertion order, which is the query's row order, which is not stable
      // across an unrelated write.
      items: [...byItem.values()].sort(
        (a, b) =>
          money(b.soldRevenue).plus(money(b.boughtSpend)).comparedTo(money(a.soldRevenue).plus(money(a.boughtSpend))) ||
          a.itemName.localeCompare(b.itemName),
      ),
      totals: { soldRevenue: S(soldRevenue), boughtSpend: S(boughtSpend), cash: S(soldRevenue.minus(boughtSpend)) },
      days: days.map((day) => ({ day, sold: soldByDay.get(day) ?? 0, bought: boughtByDay.get(day) ?? 0 })),
    };
  });

  const labelById = new Map(accounts.map((a) => [a.accountId, a.label]));

  return {
    desks,
    unparsed: {
      rows: unparsedAgg._count._all,
      gross: S(money((unparsedAgg._sum.amount ?? 0).toString()).abs()),
    },
    recent: recentRows.map((r) => ({
      settledAt: r.settledAt,
      account: labelById.get(r.accountId) ?? String(r.accountId),
      cls: r.class,
      tradeKind: r.tradeKind,
      itemName: r.itemName,
      qty: r.qty,
      unitPrice: r.unitPrice ? r.unitPrice.toString() : null, // per-unit, 6dp: not a money total
      amount: S(money(r.amount.toString())),
      counterparty: r.counterparty,
    })),
  };
}

// --- Counterparties ---------------------------------------------------------------

export interface CounterpartyRow {
  name: string;
  in: string;
  out: string; // negative or 0.00
  gross: string; // in + |out|; the sort key, shown so the ordering is reproducible
  net: string;
  count: number;
  sources: string[]; // which ledgers saw them
  /** Newest treasury posting. Null for the site-only names, which have no
   *  WhisperTxn row at all; never backfilled from WhisperSiteDay.day, which is a
   *  different observation. */
  lastSeen: Date | null;
}

export async function getCounterparties(w: WhisperWindow): Promise<CounterpartyRow[]> {
  // One FILTER aggregate replaces three separate groupBy passes (net, positive,
  // negative) and returns lastSeen for free with no extra plan node. Measured on the
  // widest realistic bound: 7.9 ms, HashAggregate over a seq scan, all shared hit.
  //
  // The site leg stays a separate query on purpose. Folding it in via a UNION ALL
  // over a jsonb lateral produces identical results and costs 55 ms instead of 8,
  // because the union forces a Sort plus GroupAggregate, and it gives up the decimal
  // string path on the blob values.
  const [treasury, siteDays, accounts] = await Promise.all([
    prisma.$queryRaw<{ name: string; cp_in: string; cp_out: string; cnt: number; last_seen: Date }[]>(Prisma.sql`
      SELECT "counterparty" AS name,
             COALESCE(SUM(amount) FILTER (WHERE amount > 0), 0)::numeric(18,2)::text AS cp_in,
             COALESCE(SUM(amount) FILTER (WHERE amount < 0), 0)::numeric(18,2)::text AS cp_out,
             COUNT(*)::int AS cnt,
             MAX("settledAt") AS last_seen
      FROM "WhisperTxn"
      WHERE "counterparty" IS NOT NULL
        AND "class" NOT IN (${Prisma.join(NON_COUNTERPARTY_CLASSES)})
        AND "settledAt" >= ${w.start} AND "settledAt" < ${w.end}
      GROUP BY "counterparty"
    `),
    prisma.whisperSiteDay.findMany({ where: { day: { gte: dayOf(w.start), lt: dayOf(w.end) } } }),
    prisma.whisperAccount.findMany(),
  ]);

  interface Acc {
    name: string;
    in: Money;
    out: Money;
    count: number;
    sources: Set<string>;
    lastSeen: Date | null;
  }
  const byKey = new Map<string, Acc>();
  // The case-folded key is the join between the treasury leg and the site leg. It
  // currently collapses nothing, so grouping by the raw name in SQL and folding here
  // reproduces today's output exactly and keeps the display-name choice.
  const accOf = (name: string): Acc => {
    const key = name.trim().toLowerCase();
    let a = byKey.get(key);
    if (!a) {
      a = { name: name.trim(), in: money(0), out: money(0), count: 0, sources: new Set(), lastSeen: null };
      byKey.set(key, a);
    }
    return a;
  };

  const accountLabels = new Set(accounts.map((a) => a.label.toLowerCase()));
  for (const t of treasury) {
    const a = accOf(t.name);
    a.in = a.in.plus(money(t.cp_in));
    a.out = a.out.plus(money(t.cp_out));
    a.count += t.cnt;
    a.sources.add("Treasury");
    if (a.lastSeen === null || t.last_seen > a.lastSeen) a.lastSeen = t.last_seen;
  }

  interface SiteCp {
    uuid: string;
    name: string | null;
    in: string;
    out: string;
    count: number;
  }
  for (const d of siteDays) {
    const detail = d.detail as { counterparties?: SiteCp[] } | null;
    for (const cp of detail?.counterparties ?? []) {
      const label = cp.name ?? cp.uuid;
      if (accountLabels.has(label.toLowerCase())) continue; // estate accounts are not counterparties
      const a = accOf(label);
      a.in = a.in.plus(money(cp.in));
      a.out = a.out.plus(money(cp.out));
      a.count += cp.count;
      a.sources.add(d.site);
    }
  }

  // Sorted by gross turnover, which is now also a visible column. It previously sorted
  // by in - out while displaying net, so the ordering could not be reproduced from the
  // table: the top row read -344,732.13 next to rows with a larger net.
  return [...byKey.values()]
    .map((a) => ({
      name: a.name,
      in: S(a.in),
      out: S(a.out),
      gross: S(a.in.minus(a.out)),
      net: S(a.in.plus(a.out)),
      count: a.count,
      sources: [...a.sources].sort(),
      lastSeen: a.lastSeen,
    }))
    // Name tiebreak, for the same reason: 797 of 1,137 counterparties appear on
    // exactly one day and many share a gross to the cent.
    .sort((a, b) => money(b.gross).comparedTo(money(a.gross)) || a.name.localeCompare(b.name));
}

// --- Recurring --------------------------------------------------------------------

const RECURRING_RANK: Record<string, number> = { MISSED: 0, ACTIVE: 1, ENDED: 2 };

/** Ordered MISSED first: a payment that did not arrive is the only row here that
 *  needs action, and alphabetical status sorted it last (ACTIVE, ENDED, MISSED). */
export async function getRecurring() {
  const rows = await prisma.whisperRecurring.findMany({ orderBy: { medianAmount: "desc" } });
  return rows
    .sort(
      (a, b) =>
        (RECURRING_RANK[a.status] ?? 9) - (RECURRING_RANK[b.status] ?? 9) ||
        money(b.medianAmount.toString()).comparedTo(money(a.medianAmount.toString())) ||
        a.counterparty.localeCompare(b.counterparty),
    )
    .map((r) => ({ ...r, medianAmount: S(money(r.medianAmount.toString())) }));
}

// --- Ads revenue ------------------------------------------------------------------

export interface AdsRevenue {
  days: string[];
  revenueByDay: number[];
  totals: { revenue: string; publisherShare: string; net: string; impressions: number; clicks: number };
  campaigns: { id: string; name: string; account: string; status: string; spend: string; impressions: number; clicks: number }[];
  publishers: { id: string; name: string; revenue: string; cost: string; impressions: number }[];
}

export async function getAdsRevenue(w: WhisperWindow): Promise<AdsRevenue> {
  const days = w.days;
  const startDay = dayOf(w.start);
  const endDay = dayOf(w.end);
  const inDays = { gte: startDay, lt: endDay };

  const [byDay, byCampaign, byPublisher, costBy, campaigns, publishers] = await Promise.all([
    prisma.adStatDay.groupBy({ by: ["day"], where: { day: inDays }, _sum: { spend: true, impressions: true, clicks: true } }),
    prisma.adStatDay.groupBy({ by: ["campaignId"], where: { day: inDays }, _sum: { spend: true, impressions: true, clicks: true } }),
    prisma.adStatDay.groupBy({ by: ["publisherId"], where: { day: inDays }, _sum: { spend: true, impressions: true } }),
    publisherCostRows(startDay, endDay, "publisher"),
    prisma.campaign.findMany({ select: { id: true, name: true, status: true, account: { select: { identityId: true } } } }),
    prisma.publisher.findMany({ select: { id: true, name: true } }),
  ]);

  const idName = new Map(publishers.map((p) => [p.id, p.name]));
  const campById = new Map(campaigns.map((c) => [c.id, c]));
  const dayMap = new Map(byDay.map((d) => [d.day, d]));

  let revenue = money(0);
  let impressions = 0;
  let clicks = 0;
  for (const d of byDay) {
    revenue = revenue.plus(money((d._sum.spend ?? 0).toString()));
    impressions += d._sum.impressions ?? 0;
    clicks += d._sum.clicks ?? 0;
  }
  let publisherShare = money(0);
  const costByPublisher = new Map(costBy.map((r) => [r.key, money(r.total)]));
  for (const cost of costByPublisher.values()) publisherShare = publisherShare.plus(cost);

  return {
    days,
    revenueByDay: days.map((d) => num(money((dayMap.get(d)?._sum.spend ?? 0).toString()))),
    totals: {
      revenue: S(revenue),
      publisherShare: toMoneyString(publisherShare),
      net: S(revenue.minus(publisherShare)),
      impressions,
      clicks,
    },
    campaigns: byCampaign
      .map((c) => ({
        id: c.campaignId,
        name: campById.get(c.campaignId)?.name ?? c.campaignId,
        account: campById.get(c.campaignId)?.account.identityId ?? "",
        status: campById.get(c.campaignId)?.status ?? "UNKNOWN",
        spend: toMoneyString(money((c._sum.spend ?? 0).toString())),
        impressions: c._sum.impressions ?? 0,
        clicks: c._sum.clicks ?? 0,
      }))
      .sort((a, b) => money(b.spend).comparedTo(money(a.spend)) || a.id.localeCompare(b.id)),
    publishers: byPublisher
      .map((p) => ({
        id: p.publisherId,
        name: idName.get(p.publisherId) ?? p.publisherId,
        revenue: toMoneyString(money((p._sum.spend ?? 0).toString())),
        cost: toMoneyString(costByPublisher.get(p.publisherId) ?? money(0)),
        impressions: p._sum.impressions ?? 0,
      }))
      .sort((a, b) => money(b.revenue).comparedTo(money(a.revenue)) || a.id.localeCompare(b.id)),
  };
}

// --- Live shop listings (optional; fail-open) ---------------------------------------

// The shop registry is mirrored by whisperSignSync and read from WhisperSignDay
// (src/lib/whisper/shops.ts). fetchOurShops used to make a 4-second blocking outbound
// call on every render of the trade page, so a GnomeStats hiccup deleted the section
// and nothing was ever written down: there was no yesterday to compare against.
