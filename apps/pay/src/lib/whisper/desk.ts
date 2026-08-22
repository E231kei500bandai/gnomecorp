import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { money, toMoneyString, type Money } from "@/lib/money";
import { classifyAccountType } from "./measures";

/**
 * The Desk: what changed since you last looked, and what needs deciding.
 *
 * The landing page was a scroll through current state, which answers "what are the
 * numbers" and never "what should I do". A state scroll is also the one page shape
 * that reads identically whether or not anything happened, so it trains its reader to
 * skim it.
 */

const S = (d: Money) => toMoneyString(d);

// --- the ribbon --------------------------------------------------------------------

export interface HeldLine {
  label: string;
  amount: string | null;
  /** Why a figure is absent, when it is. A blank cell reads as a zero. */
  note: string | null;
}

export interface Ribbon {
  /** Cash the estate HOLDS, per perspective, never summed across them. */
  held: HeldLine[];
  proven: { observed: number; total: number; drift: string; lastObservation: Date | null };
  fresh: { source: string; at: Date | null; detail: string }[];
  since: {
    /** Null before the first explicit mark-seen, where a delta has no meaning. */
    seenAt: Date | null;
    postings: number;
    sessions: number;
    net: string;
    largest: string;
  };
}

/**
 * HELD never sums across perspectives.
 *
 * Firm treasury cash is money those firms hold, and much of it is other people's:
 * rendering the firm balances as one net-worth figure would count millions of
 * GnomeFundMe custodial deposits as the owner's money. That is the exact defect that
 * produced the old Overview Revenue KPI, so the lines stay apart and the total is not
 * offered.
 */
export async function getRibbon(): Promise<Ribbon> {
  const [accounts, spine, siteDays, jobs, seen] = await Promise.all([
    prisma.whisperAccount.findMany({ orderBy: { accountId: "asc" } }),
    prisma.whisperAccountDay.findMany({ orderBy: { day: "desc" }, take: 400 }),
    prisma.whisperSiteDay.findMany({ orderBy: { day: "desc" }, take: 40 }),
    prisma.jobRun.findMany({ where: { name: { startsWith: "whisper" } } }),
    prisma.whisperSeen.findUnique({ where: { scope: "global" } }),
  ]);

  const held: HeldLine[] = accounts.map((a) => ({
    label: a.label ?? String(a.accountId),
    amount: S(money((a.cachedBalance ?? 0).toString())),
    note: null,
  }));

  // The site legs are stated on their own lines, split into money the estate owns and
  // money it merely holds. An unmapped claim type is surfaced rather than dropped from
  // both subtotals, which is what previously made a new type stop being counted.
  const latestBySite = new Map<string, (typeof siteDays)[number]>();
  for (const d of siteDays) if (!latestBySite.has(d.site)) latestBySite.set(d.site, d);
  for (const [site, row] of latestBySite) {
    const blob = (row.balancesByType ?? {}) as Record<string, string>;
    let own = money(0);
    let custodial = money(0);
    let unmapped = 0;
    for (const [type, v] of Object.entries(blob)) {
      const bucket = classifyAccountType(type);
      if (bucket === "OWN") own = own.plus(money(v));
      else if (bucket === "CUSTODIAL") custodial = custodial.plus(money(v));
      else unmapped++;
    }
    held.push({
      label: `${site} own funds`,
      amount: row.balanceAt ? S(own) : null,
      note: row.balanceAt
        ? `holds ${S(custodial)} for others${unmapped ? `, ${unmapped} unmapped claim type(s)` : ""}`
        : "no observed balance on this day, so the split is unknown",
    });
  }

  const observed = spine.filter((r) => r.observedClose !== null);
  const drift = observed.reduce((a, r) => a.plus(money((r.drift ?? 0).toString()).abs()), money(0));

  const CADENCE: Record<string, string> = {
    whisperTreasurySync: "treasury",
    whisperSignSync: "signs",
    whisperMarketSync: "market",
    whisperSiteSync: "sites",
    whisperClassify: "classify",
    whisperFindings: "findings",
  };
  const fresh = Object.entries(CADENCE).map(([name, label]) => {
    const j = jobs.find((x) => x.name === name);
    return {
      source: label,
      at: j?.lastSuccessAt ?? null,
      detail: j?.lastError ? j.lastError.slice(0, 60) : summarise(j?.lastResult),
    };
  });

  const since = await getSince(seen?.watermark as Record<string, string> | undefined);

  return {
    held,
    proven: {
      observed: observed.length,
      total: spine.length,
      drift: S(drift),
      lastObservation: observed[0]?.observedAt ?? null,
    },
    fresh,
    since: { seenAt: seen?.seenAt ?? null, ...since },
  };
}

function summarise(result: unknown): string {
  if (!result || typeof result !== "object") return "";
  return Object.entries(result as Record<string, unknown>)
    .filter(([, v]) => typeof v === "number" && v !== 0)
    .slice(0, 3)
    .map(([k, v]) => `${k} ${v}`)
    .join(" ");
}

// --- since last look -----------------------------------------------------------------

/**
 * Everything past the per-account high-water mark.
 *
 * Reading this does NOT advance the mark. A reload shows the same delta, which is the
 * only behaviour under which "since you last looked" is true: advancing on render
 * means a prefetch empties the panel for a page nobody opened.
 */
async function getSince(
  watermark: Record<string, string> | undefined,
): Promise<{ postings: number; sessions: number; net: string; largest: string }> {
  if (!watermark || Object.keys(watermark).length === 0) {
    return { postings: 0, sessions: 0, net: "0.00", largest: "0.00" };
  }
  const clauses = Object.entries(watermark)
    .filter(([a, p]) => /^\d+$/.test(a) && /^\d+$/.test(p))
    .map(([a, p]) => `("accountId" = ${Number(a)} AND "postingId" > ${BigInt(p)})`);
  if (clauses.length === 0) return { postings: 0, sessions: 0, net: "0.00", largest: "0.00" };

  const [row] = await prisma.$queryRawUnsafe<{ n: number; net: string; largest: string; sessions: number }[]>(`
    SELECT COUNT(*)::int AS n,
           COALESCE(SUM("amount"), 0)::numeric(18,2)::text AS net,
           COALESCE(MAX(ABS("amount")), 0)::numeric(18,2)::text AS largest,
           COUNT(DISTINCT ("accountId", "itemName", "counterparty", "tradeKind"))::int AS sessions
    FROM "WhisperTxn"
    WHERE ${clauses.join(" OR ")}
  `);
  return { postings: row?.n ?? 0, sessions: row?.sessions ?? 0, net: row?.net ?? "0.00", largest: row?.largest ?? "0.00" };
}

/** Arrivals since the mark, at session grain: consecutive trades of one item with one
 *  party collapse into the visit they were. */
export interface Arrival {
  accountLabel: string;
  counterparty: string | null;
  itemName: string | null;
  tradeKind: string | null;
  cls: string;
  amount: string;
  qty: number | null;
  fills: number;
  firstAt: Date;
  lastAt: Date;
}

export async function getArrivals(limit = 40): Promise<Arrival[]> {
  const seen = await prisma.whisperSeen.findUnique({ where: { scope: "global" } });
  const watermark = (seen?.watermark ?? {}) as Record<string, string>;
  const clauses = Object.entries(watermark)
    .filter(([a, p]) => /^\d+$/.test(a) && /^\d+$/.test(p))
    .map(([a, p]) => `(t."accountId" = ${Number(a)} AND t."postingId" > ${BigInt(p)})`);
  if (clauses.length === 0) return [];

  return prisma.$queryRawUnsafe<Arrival[]>(`
    SELECT COALESCE(a."label", t."accountId"::text) AS "accountLabel",
           t."counterparty",
           t."itemName",
           t."tradeKind",
           MIN(t."class") AS cls,
           SUM(t."amount")::numeric(18,2)::text AS amount,
           SUM(t."qty")::int AS qty,
           COUNT(*)::int AS fills,
           MIN(t."settledAt") AS "firstAt",
           MAX(t."settledAt") AS "lastAt"
    FROM "WhisperTxn" t
    LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
    WHERE ${clauses.join(" OR ")}
    GROUP BY 1, 2, 3, 4
    ORDER BY ABS(SUM(t."amount")) DESC
    LIMIT ${Math.min(200, limit)}
  `);
}

/** The current per-account high-water mark, which the mark-seen action writes. */
export async function currentWatermark(): Promise<Record<string, string>> {
  const rows = await prisma.$queryRaw<{ accountId: number; hi: bigint | null }[]>`
    SELECT "accountId", MAX("postingId") AS hi FROM "WhisperTxn" GROUP BY 1
  `;
  return Object.fromEntries(rows.filter((r) => r.hi !== null).map((r) => [String(r.accountId), String(r.hi)]));
}

// --- saved views ---------------------------------------------------------------------

export interface SavedView {
  id: string;
  name: string;
  path: string;
  href: string;
  pinned: boolean;
  lastViewedAt: Date | null;
}

export async function getViews(): Promise<SavedView[]> {
  const rows = await prisma.whisperView.findMany({ orderBy: [{ pinned: "desc" }, { sortIndex: "asc" }, { name: "asc" }] });
  return rows.map((v) => {
    const q = (v.query ?? {}) as Record<string, string>;
    const p = new URLSearchParams();
    for (const [k, val] of Object.entries(q)) if (val) p.set(k, String(val));
    const s = p.toString();
    return {
      id: v.id,
      name: v.name,
      path: v.path,
      href: s ? `${v.path}?${s}` : v.path,
      pinned: v.pinned,
      lastViewedAt: v.lastViewedAt,
    };
  });
}

export async function getSets(): Promise<{ id: string; name: string; kind: string; size: number }[]> {
  const rows = await prisma.whisperSet.findMany({ orderBy: { name: "asc" } });
  return rows.map((s) => ({ id: s.id, name: s.name, kind: s.kind, size: s.keys.length }));
}
