import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { money, toMoneyString } from "@/lib/money";

/**
 * What each feed actually covers, and what it does not.
 *
 * Every surface reads mirrors of external systems, and until now the only signal
 * that one had gaps was a blank cell, which reads as a zero. The market mirror
 * covered 210 of 351 traded names and nothing said so; the balance spine is DERIVED
 * before the accrual started and rendered identically to an observed figure; the
 * site blob is a live snapshot filed under a day nobody measured.
 *
 * This is the surface that answers "can I trust this number", and it is deliberately
 * an anti-join rather than a status flag: it reports what is MISSING by comparing
 * what a feed should hold against what it does.
 */

export type Health = "ok" | "partial" | "stale" | "absent";

export interface SourceCoverage {
  key: string;
  label: string;
  /** What the feed is for, in the owner's terms. */
  purpose: string;
  health: Health;
  /** The independent as-of for this feed. Never a page-level timestamp. */
  asOf: Date | null;
  rows: number;
  /** Populated when the feed is a mirror of an enumerable set. */
  expected: number | null;
  covered: number | null;
  missing: number | null;
  detail: string;
}

const DAY_MS = 86_400_000;
const ageHours = (d: Date | null) => (d ? (Date.now() - d.getTime()) / 3_600_000 : Infinity);

export async function getCoverage(): Promise<SourceCoverage[]> {
  const [jobs, txnAgg, accounts, spine, siteDays, marketAgg, tradedNames, marketKeys, unclassified] = await Promise.all([
    prisma.jobRun.findMany({ where: { name: { startsWith: "whisper" } } }),
    prisma.whisperTxn.aggregate({ _count: { _all: true }, _max: { settledAt: true }, _min: { settledAt: true } }),
    prisma.whisperAccount.findMany(),
    prisma.whisperAccountDay.findMany({ orderBy: { day: "desc" }, take: 400 }),
    prisma.whisperSiteDay.findMany({ orderBy: { day: "desc" } }),
    prisma.whisperMarketDay.aggregate({ _count: { _all: true }, _max: { syncedAt: true } }),
    prisma.whisperTxn.findMany({
      where: { itemName: { not: null }, tradeKind: { not: null } },
      select: { itemName: true },
      distinct: ["itemName"],
    }),
    prisma.whisperMarketDay.findMany({ select: { itemKey: true }, distinct: ["itemKey"] }),
    prisma.whisperTxn.count({ where: { class: { in: ["TRADE_SALE", "TRADE_BUY"] }, tradeKind: null } }),
  ]);

  const job = (name: string) => jobs.find((j) => j.name === name) ?? null;
  const out: SourceCoverage[] = [];

  // --- treasury feed -------------------------------------------------------------
  {
    const j = job("whisperTreasurySync");
    const asOf = j?.lastSuccessAt ?? null;
    const skipped = (j?.lastResult as { skipped?: boolean } | null)?.skipped === true;
    out.push({
      key: "treasury",
      label: "Treasury postings",
      purpose: "Every figure in the area, except ads and the shop registry.",
      health: skipped ? "absent" : ageHours(asOf) > 1 ? "stale" : "ok",
      asOf,
      rows: txnAgg._count._all,
      expected: null,
      covered: null,
      missing: null,
      detail: skipped
        ? "The sync is gated off, so the mirror is frozen at its last real run."
        : `${txnAgg._min.settledAt?.toISOString().slice(0, 10) ?? "?"} to ${txnAgg._max.settledAt?.toISOString().slice(0, 10) ?? "?"}, ${accounts.length} accounts.`,
    });
  }

  // --- classification ------------------------------------------------------------
  {
    const j = job("whisperClassify");
    const behind = await prisma.whisperTxn.count({ where: { classVersion: { lt: 2 } } });
    out.push({
      key: "classification",
      label: "Classification",
      purpose: "Which class and subclass each posting carries, and which rule decided.",
      health: behind > 0 ? "partial" : unclassified > 0 ? "partial" : "ok",
      asOf: j?.lastSuccessAt ?? null,
      rows: txnAgg._count._all,
      expected: txnAgg._count._all,
      covered: txnAgg._count._all - behind,
      missing: behind,
      detail:
        behind > 0
          ? `${behind.toLocaleString("en-US")} postings are behind the current rule version and will be replayed.`
          : unclassified > 0
            ? `${unclassified} ChestShop postings have an unrecognised memo, so their side is unknown and they are in neither book.`
            : "Every posting classified at the current rule version.",
    });
  }

  // --- balance spine -------------------------------------------------------------
  {
    const observed = spine.filter((r) => r.observedClose !== null);
    const drifting = observed.filter((r) => r.drift !== null && r.drift.toString() !== "0");
    const asOf = observed[0]?.observedAt ?? null;
    out.push({
      key: "balances",
      label: "Balance spine",
      purpose: "As-of cash position, and the only completeness check on the feed.",
      health: observed.length === 0 ? "partial" : drifting.length > 0 ? "stale" : "ok",
      asOf,
      rows: spine.length,
      expected: spine.length,
      covered: observed.length,
      missing: spine.length - observed.length,
      detail:
        observed.length === 0
          ? "Every row is DERIVED: rolled back through the same sum it would be checked against, so it can only agree with itself."
          : `${observed.length} independently observed ${observed.length === 1 ? "day" : "days"}; the rest are DERIVED and prove nothing.`,
    });
  }

  // --- market mirror -------------------------------------------------------------
  {
    const j = job("whisperMarketSync");
    const traded = new Set(tradedNames.map((t) => t.itemName!).filter(Boolean));
    const have = new Set(marketKeys.map((m) => m.itemKey));
    const missing = [...traded].filter((k) => !have.has(k));
    out.push({
      key: "market",
      label: "Market prices",
      purpose: "The competing price for anything traded. Every market cell in the area.",
      health: missing.length === 0 ? "ok" : missing.length > traded.size / 2 ? "absent" : "partial",
      asOf: marketAgg._max.syncedAt ?? j?.lastSuccessAt ?? null,
      rows: marketAgg._count._all,
      expected: traded.size,
      covered: traded.size - missing.length,
      missing: missing.length,
      detail:
        missing.length === 0
          ? "Every traded item has a market row."
          : `${missing.length} of ${traded.size} traded items have no market row, so their market cells are blank rather than zero. Examples: ${missing.slice(0, 4).join(", ")}.`,
    });
  }

  // --- site ledgers --------------------------------------------------------------
  {
    const j = job("whisperSiteSync");
    const stamped = siteDays.filter((s) => s.balanceAt !== null);
    const sites = new Set(siteDays.map((s) => s.site));
    out.push({
      key: "sites",
      label: "Site ledgers",
      purpose: "GnomeStack and GnomeFundMe custodial and own funds.",
      health: siteDays.length === 0 ? "absent" : stamped.length === 0 ? "partial" : "ok",
      asOf: stamped[0]?.balanceAt ?? j?.lastSuccessAt ?? null,
      rows: siteDays.length,
      expected: siteDays.length,
      covered: stamped.length,
      missing: siteDays.length - stamped.length,
      detail:
        siteDays.length === 0
          ? "No site days mirrored."
          : `${sites.size} site(s). Only ${stamped.length} row(s) carry an observed balance; the rest hold flows only, because the balance blob is a live snapshot and was previously smeared across the whole re-request window.`,
    });
  }

  // --- sign registry ---------------------------------------------------------------
  {
    const [latest] = await prisma.$queryRaw<{ day: string | null }[]>`
      SELECT MAX("day") AS day FROM "WhisperSignDay"
    `;
    const day = latest?.day ?? null;
    const signs = day
      ? await prisma.whisperSignDay.findMany({ where: { day }, select: { observedAt: true, stockAt: true, itemKey: true } })
      : [];
    const asOf = signs.reduce<Date | null>((a, r) => (a === null || r.observedAt > a ? r.observedAt : a), null);
    // stockAt is upstream's own change clock and arrives only on the widened
    // projection. Its absence means the GnomeStats deploy carrying it has not landed,
    // which is a stated fact rather than a column of nulls nobody can explain.
    const dated = signs.filter((r) => r.stockAt !== null).length;
    out.push({
      key: "signs",
      label: "Sign registry",
      purpose: "The posted ladder: which signs exist, at what price, with what stock.",
      health: signs.length === 0 ? "absent" : ageHours(asOf) > 1 ? "stale" : dated === 0 ? "partial" : "ok",
      asOf,
      rows: signs.length,
      expected: signs.length,
      covered: dated,
      missing: signs.length - dated,
      detail:
        signs.length === 0
          ? "No sign day mirrored. Every posted price and stock figure in the area is absent, not zero."
          : dated === 0
            ? `${signs.length} signs on ${day}, none carrying an upstream stock clock, so every stock figure is dated by our read rather than by when it changed.`
            : `${signs.length} signs on ${day}, ${dated} carrying upstream's own stock clock.`,
    });
  }

  // --- item spine ------------------------------------------------------------------
  {
    const j = job("whisperItemSync");
    const items = await prisma.whisperItem.findMany({
      select: { itemKey: true, variantKey: true, marketSeenAt: true, signSeenAt: true, tradeRows: true },
    });
    const mapped = items.filter((i) => i.variantKey !== null).length;
    out.push({
      key: "items",
      label: "Item spine",
      purpose: "Which feeds know each item, so a blank cell is distinguishable from a zero.",
      health: items.length === 0 ? "absent" : mapped === 0 ? "partial" : "ok",
      asOf: j?.lastSuccessAt ?? null,
      rows: items.length,
      expected: items.length,
      covered: mapped,
      missing: items.length - mapped,
      detail:
        items.length === 0
          ? "The spine has not been built yet."
          : `${mapped} of ${items.length} items carry a variant key. The rest are unmapped and are never merged into a neighbour.`,
    });
  }

  // --- competitive frame -----------------------------------------------------------
  {
    const [latest] = await prisma.$queryRaw<{ day: string | null }[]>`
      SELECT MAX("day") AS day FROM "WhisperCompetitorDay"
    `;
    const rows = latest?.day
      ? await prisma.whisperCompetitorDay.findMany({ where: { day: latest.day } })
      : [];
    const listed = await prisma.whisperSignDay.findMany({
      where: { itemKey: { not: null } },
      select: { itemKey: true },
      distinct: ["itemKey"],
    });
    const framed = new Set(rows.map((r) => r.itemKey));
    const missing = listed.filter((l) => !framed.has(l.itemKey!)).length;
    const uncontested = rows.filter((r) => r.competingShops === 0).length;
    out.push({
      key: "competition",
      label: "Competitive frame",
      purpose: "Who else sells what we sell, with our own signs excluded before aggregation.",
      health: rows.length === 0 ? "absent" : missing > 0 ? "partial" : "ok",
      asOf: rows[0]?.observedAt ?? null,
      rows: rows.length,
      expected: listed.length,
      covered: rows.length,
      missing,
      detail:
        rows.length === 0
          ? "Nothing framed yet, so every competitive cell is absent rather than uncontested."
          : `${uncontested} of ${rows.length} items have no live competing sign at all, which is a fact about the market rather than a ranking.`,
    });
  }

  // --- sign history ------------------------------------------------------------------
  {
    const [events, listings, oldest, newest] = await Promise.all([
      prisma.whisperSignEvent.count(),
      prisma.whisperListing.count(),
      prisma.whisperSignEvent.findFirst({ orderBy: { capturedAt: "asc" }, select: { capturedAt: true } }),
      prisma.whisperSignEvent.findFirst({ orderBy: { capturedAt: "desc" }, select: { capturedAt: true } }),
    ]);
    const scoped = await prisma.whisperSignEvent.count({ where: { listingId: { not: null } } });
    out.push({
      key: "signhistory",
      label: "Sign history",
      purpose: "Per-sign price and stock changes, scoped to a selling era.",
      health: events === 0 ? "absent" : scoped === 0 ? "partial" : ageHours(newest?.capturedAt ?? null) > 6 ? "stale" : "ok",
      asOf: newest?.capturedAt ?? null,
      rows: events,
      expected: events,
      covered: scoped,
      missing: events - scoped,
      detail:
        events === 0
          ? "No sign change mirrored yet."
          : `${listings} listing era(s); ${events - scoped} event(s) predate the listing model and cannot be scoped to one, so a repurposed sign's earlier deltas stay unattributed rather than inherited. Observed ${oldest?.capturedAt?.toISOString().slice(0, 10) ?? "?"} onward.`,
    });
  }

  return out;
}

/** Total money sitting behind rows the tool cannot fully explain, so the gap has a
 *  size rather than only a description. */
export async function getUnexplained(): Promise<{ rows: number; gross: string }> {
  const agg = await prisma.whisperTxn.aggregate({
    where: { class: { in: ["TRADE_SALE", "TRADE_BUY"] }, tradeKind: null },
    _count: { _all: true },
    _sum: { amount: true },
  });
  return {
    rows: agg._count._all,
    gross: toMoneyString(money((agg._sum.amount ?? 0).toString()).abs()),
  };
}

export { DAY_MS };
