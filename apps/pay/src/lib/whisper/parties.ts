import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { money, toMoneyString, type Money } from "@/lib/money";
import { NON_COUNTERPARTY_CLASSES } from "./measures";
import { clampPage, containsPattern, resolveQuery, shareOf, tailOf, type RowSetQuery, type Tail } from "./rowset";
import type { WhisperWindow } from "./window";

/**
 * Counterparties as a row set: searchable, sortable, paged, footed and exportable.
 *
 * It was one unsorted table over 1,000+ names with no search and no paging, which
 * is unusable at that cardinality and is why the surface lost to writing the query
 * by hand.
 *
 * Two legs, deliberately kept apart. The Treasury leg is postings we hold. The site
 * leg comes from WhisperSiteDay.detail, whose counterparties have no WhisperTxn row
 * at all and therefore no lastSeen; folding them into one statement costs 55 ms
 * against 8 and gives up the decimal-string path on the blob values.
 */

const S = (d: Money) => toMoneyString(d);

export const PARTY_SORTS = ["gross", "net", "in", "out", "txns", "name", "lastSeen"] as const;

const SORT_SQL: Record<string, (r: PartyRow) => number | string> = {
  gross: (r) => Math.abs(Number(r.gross)),
  net: (r) => Number(r.net),
  in: (r) => Number(r.in),
  out: (r) => Number(r.out),
  txns: (r) => r.txns,
  name: (r) => r.name.toLowerCase(),
  lastSeen: (r) => (r.lastSeen ? r.lastSeen.getTime() : 0),
};

export interface PartyRow {
  name: string;
  in: string;
  out: string;
  gross: string;
  net: string;
  txns: number;
  sources: string[];
  lastSeen: Date | null;
  /** Share of the period's total gross, so a rank is readable without arithmetic. */
  share: string | null;
  /** Days since lastSeen, so "gone quiet" is a sort rather than a scan. */
  quietDays: number | null;
}

export interface PartyPage {
  rows: PartyRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  sort: string;
  dir: "asc" | "desc";
  q: string;
  grandGross: string;
  /** What the visible page is not showing, so the rows foot to the total. */
  tail: Tail;
}

export async function getPartyPage(w: WhisperWindow, query: RowSetQuery): Promise<PartyPage> {
  const r = resolveQuery(query, PARTY_SORTS, "gross");

  // The search predicate lives in SQL on the treasury leg so paging is honest, and
  // is applied in JS to the site leg, which is a JSONB blob with no index either way.
  const search = r.q ? Prisma.sql`AND "counterparty" ILIKE ${containsPattern(r.q)} ESCAPE '\\'` : Prisma.empty;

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
        ${search}
      GROUP BY 1
    `),
    prisma.whisperSiteDay.findMany({
      where: { day: { gte: w.start.toISOString().slice(0, 10), lt: w.end.toISOString().slice(0, 10) } },
    }),
    prisma.whisperAccount.findMany(),
  ]);

  interface Acc {
    name: string;
    in: Money;
    out: Money;
    txns: number;
    sources: Set<string>;
    lastSeen: Date | null;
  }
  const byKey = new Map<string, Acc>();
  const accOf = (name: string): Acc => {
    const key = name.trim().toLowerCase();
    let a = byKey.get(key);
    if (!a) {
      a = { name: name.trim(), in: money(0), out: money(0), txns: 0, sources: new Set(), lastSeen: null };
      byKey.set(key, a);
    }
    return a;
  };

  for (const t of treasury) {
    const a = accOf(t.name);
    a.in = a.in.plus(money(t.cp_in));
    a.out = a.out.plus(money(t.cp_out));
    a.txns += t.cnt;
    a.sources.add("Treasury");
    if (a.lastSeen === null || t.last_seen > a.lastSeen) a.lastSeen = t.last_seen;
  }

  const accountLabels = new Set(accounts.map((a) => a.label.toLowerCase()));
  const needle = r.q.toLowerCase();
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
      if (needle && !label.toLowerCase().includes(needle)) continue;
      const a = accOf(label);
      a.in = a.in.plus(money(cp.in));
      a.out = a.out.plus(money(cp.out));
      a.txns += cp.count;
      a.sources.add(d.site);
    }
  }

  const now = Date.now();
  let grand = money(0);
  const all: PartyRow[] = [...byKey.values()].map((a) => {
    const gross = a.in.minus(a.out);
    grand = grand.plus(gross);
    return {
      name: a.name,
      in: S(a.in),
      out: S(a.out),
      gross: S(gross),
      net: S(a.in.plus(a.out)),
      txns: a.txns,
      sources: [...a.sources].sort(),
      lastSeen: a.lastSeen,
      share: null,
      quietDays: a.lastSeen ? Math.floor((now - a.lastSeen.getTime()) / 86_400_000) : null,
    };
  });

  const grandGross = S(grand);
  for (const row of all) row.share = shareOf(row.gross, grandGross);

  // A minimum threshold folds small rows into the tail rather than hiding them, so
  // the page still foots.
  const kept = r.minAbs > 0 ? all.filter((x) => Math.abs(Number(x.gross)) >= r.minAbs) : all;

  const mul = r.dir === "asc" ? 1 : -1;
  const pick = SORT_SQL[r.sort] ?? SORT_SQL.gross;
  kept.sort((a, b) => {
    const x = pick(a);
    const y = pick(b);
    if (typeof x === "string" || typeof y === "string") return mul * String(x).localeCompare(String(y));
    return mul * (x - y);
  });

  const { page, totalPages, skip } = clampPage(r.page, kept.length, r.pageSize);
  const rows = kept.slice(skip, skip + r.pageSize);

  const shownTotal = rows.reduce((acc, x) => acc.plus(money(x.gross)), money(0));
  const keptTotal = kept.reduce((acc, x) => acc.plus(money(x.gross)), money(0));

  return {
    rows,
    total: kept.length,
    page,
    pageSize: r.pageSize,
    totalPages,
    sort: r.sort,
    dir: r.dir,
    q: r.q,
    grandGross,
    tail: tailOf(rows.length, S(shownTotal), kept.length, S(keptTotal)),
  };
}

/** Every matching row, ordered as the screen orders them, for the CSV route. No
 *  cap: a truncated export of a financial surface is an evidence-integrity failure. */
export async function partyCsvLines(w: WhisperWindow, query: RowSetQuery): Promise<string[]> {
  const page = await getPartyPage(w, { ...query, page: 1, pageSize: 100_000 });
  const q = (v: string | null) => {
    const s = v ?? "";
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const lines = ["﻿" + ["name", "in", "out", "gross", "net", "txns", "sources", "lastSeen", "quietDays"].map(q).join(",") + "\r\n"];
  for (const r of page.rows) {
    lines.push(
      [
        q(r.name),
        r.in,
        r.out,
        r.gross,
        r.net,
        String(r.txns),
        q(r.sources.join(" ")),
        q(r.lastSeen ? r.lastSeen.toISOString() : ""),
        r.quietDays === null ? "" : String(r.quietDays),
      ].join(",") + "\r\n",
    );
  }
  return lines;
}

// --- resolved identity ---------------------------------------------------------------

export interface PartyIdentity {
  partyKey: string;
  display: string;
  kind: string;
  /** How many distinct counterparty strings collapsed into this one party. Above one,
   *  the feed was naming the same party several ways. */
  spellings: number;
  names: string[];
  rows: number;
  gross: string;
  resolvedAccountId: number | null;
  resolvedAt: Date | null;
  eliminated: boolean;
}

export interface IdentityPage {
  rows: PartyIdentity[];
  /** Distinct counterparty strings against distinct parties. The gap is the memo
   *  grammar's whole output: every payout id that named the same firm. */
  names: number;
  parties: number;
  resolved: number;
  eliminatedRows: number;
  eliminatedGross: string;
}

/**
 * Who the counterparties actually are, after the memo grammar.
 *
 * The counterparty column carries a memo fragment whenever the transfer was not a
 * plain send, so one firm appears under every payout id it was ever named through.
 * This page is where that collapse is visible as a number rather than assumed.
 */
export async function getIdentities(limit = 100): Promise<IdentityPage> {
  const [parties, nameCount, partyCount, resolved, elim] = await Promise.all([
    prisma.whisperParty.findMany({ orderBy: { gross: "desc" }, take: limit }),
    prisma.whisperTxn.findMany({ where: { counterparty: { not: null } }, select: { counterparty: true }, distinct: ["counterparty"] }),
    prisma.whisperTxn.findMany({ where: { partyKey: { not: null } }, select: { partyKey: true }, distinct: ["partyKey"] }),
    prisma.whisperParty.count({ where: { resolvedAccountId: { not: null } } }),
    prisma.whisperTxn.aggregate({ where: { eliminated: true }, _count: { _all: true }, _sum: { amount: true } }),
  ]);

  const entityKeys = new Set(
    (
      await prisma.whisperTxn.findMany({
        where: { entityKey: { not: null } },
        select: { entityKey: true, partyKey: true },
        distinct: ["partyKey"],
      })
    )
      .filter((r) => r.entityKey)
      .map((r) => r.partyKey!),
  );

  return {
    names: nameCount.length,
    parties: partyCount.length,
    resolved,
    eliminatedRows: elim._count._all,
    eliminatedGross: toMoneyString(money((elim._sum.amount ?? 0).toString()).abs()),
    rows: parties.map((p) => ({
      partyKey: p.partyKey,
      display: p.displayNames[0] ?? p.partyKey,
      kind: p.kind,
      spellings: p.displayNames.length,
      names: p.displayNames,
      rows: p.rows,
      gross: toMoneyString(money(p.gross.toString())),
      resolvedAccountId: p.resolvedAccountId,
      resolvedAt: p.resolvedAt,
      eliminated: entityKeys.has(p.partyKey),
    })),
  };
}
