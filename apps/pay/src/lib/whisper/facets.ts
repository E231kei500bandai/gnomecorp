import "@/lib/server-guard";
import { Prisma } from "@/generated/prisma/client";

/**
 * The one predicate object every whisper surface speaks.
 *
 * A drill used to be a boolean: a figure said it was openable without saying with
 * what, which is why nothing consumed it. A `Facets` object says exactly which rows
 * sit behind a number, and the same object is consumed by the screen, the CSV route
 * and the SQL route, so those three cannot diverge.
 *
 * This is a superset of the Ledger's filter keys. The extra columns are the ones that
 * say WHY a row is classified the way it is (subclass, ruleKey, classVersion) plus the
 * magnitude and time-of-day cuts a rank row needs to reproduce itself.
 */
export interface Facets {
  account?: string;
  cls?: string;
  /** Comma-separated class list, for a measure that spans several. `cls` alone
   *  cannot express a set, and a measure over three classes drilled to one of them
   *  would open a third of its own rows. */
  clsIn?: string;
  subclass?: string;
  tradeKind?: string;
  ruleKey?: string;
  classVersion?: string;
  pluginSystem?: string;
  counterparty?: string;
  item?: string;
  /** Exact membership, newline-separated. A named set expands into one of these rather
   *  than into a chain of ILIKE terms: a set is a list of keys somebody chose, so it
   *  matches them exactly and never a value that merely contains one of them. */
  counterpartyIn?: string;
  itemIn?: string;
  /** Resolved identity rather than the spelling the feed used. `party` is the whole
   *  point of the grammar: filtering on a counterparty string misses the fifty rows
   *  that named the same firm through a payout id. */
  party?: string;
  entity?: string;
  /** "1" for money that never left the estate, "0" for money that did. */
  eliminated?: string;
  memo?: string;
  /** Free text ORed across memo, counterparty and itemName. */
  q?: string;
  from?: string; // YYYY-MM-DD, inclusive
  to?: string; // YYYY-MM-DD, inclusive of the whole day
  minAbs?: string;
  maxAbs?: string;
  minQty?: string;
  hour?: string; // '00'..'23', UTC
  dow?: string; // '0'..'6', Sunday = 0, UTC
  /** Only rows whose counterparty is present, or only rows where it is null. */
  hasCounterparty?: string;
}

export const FACET_KEYS = [
  "account", "cls", "clsIn", "subclass", "tradeKind", "ruleKey", "classVersion", "pluginSystem",
  "counterparty", "counterpartyIn", "party", "entity", "eliminated", "item", "itemIn", "memo", "q", "from", "to", "minAbs", "maxAbs", "minQty",
  "hour", "dow", "hasCounterparty",
] as const;

/** LIKE metacharacters are literal in a user's search box. Prisma `contains` and a
 *  bare ILIKE both treat them as wildcards, and prod carries 152 counterparty values
 *  with an underscore and 41 with a percent. */
export function likeLiteral(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}
const contains = (s: string) => `%${likeLiteral(s)}%`;
const utcDay = (s: string) => Date.parse(`${s}T00:00:00.000Z`);
/** Newline-separated because item and counterparty names carry commas. */
const splitList = (v: string | undefined): string[] =>
  (v ?? "").split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 2000);

const num = (s: string | undefined): number | null => {
  if (!s?.trim()) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

/**
 * Conditions over `WhisperTxn t`, as a list rather than a WHERE clause, so a caller
 * splices them into its own query without a "did I already open the WHERE" branch.
 *
 * Every branch guards on a non-empty trimmed value. A GET form serialises blank
 * fields, so a bare submit arrives as `?counterparty=&item=`, and
 * `counterparty ILIKE '%%'` is both a full scan and a silent exclusion of every null
 * row. Unknown or unparseable values drop their clause rather than erroring, so a
 * hand-edited URL degrades instead of 500ing.
 */
export function facetConditions(f: Facets): Prisma.Sql[] {
  const and: Prisma.Sql[] = [];

  const acct = f.account?.trim();
  if (acct && /^\d{1,9}$/.test(acct)) and.push(Prisma.sql`t."accountId" = ${Number(acct)}`);

  const cls = f.cls?.trim();
  if (cls) and.push(Prisma.sql`t."class" = ${cls}`);

  const clsIn = f.clsIn?.trim();
  if (clsIn) {
    const list = clsIn.split(",").map((x) => x.trim()).filter(Boolean);
    if (list.length) and.push(Prisma.sql`t."class" IN (${Prisma.join(list.map((c) => Prisma.sql`${c}`))})`);
  }

  const sub = f.subclass?.trim();
  if (sub) and.push(Prisma.sql`t."subclass" = ${sub}`);

  const tk = f.tradeKind?.trim();
  if (tk) and.push(Prisma.sql`t."tradeKind" = ${tk}`);

  const rk = f.ruleKey?.trim();
  if (rk) and.push(Prisma.sql`t."ruleKey" = ${rk}`);

  const cv = f.classVersion?.trim();
  if (cv && /^\d{1,9}$/.test(cv)) and.push(Prisma.sql`t."classVersion" = ${Number(cv)}`);

  const ps = f.pluginSystem?.trim();
  if (ps) and.push(Prisma.sql`t."pluginSystem" = ${ps}`);

  const cp = f.counterparty?.trim();
  if (cp) and.push(Prisma.sql`t."counterparty" ILIKE ${contains(cp)} ESCAPE '\\'`);

  const it = f.item?.trim();
  if (it) and.push(Prisma.sql`t."itemName" ILIKE ${contains(it)} ESCAPE '\\'`);

  const cpIn = splitList(f.counterpartyIn);
  if (cpIn.length) and.push(Prisma.sql`t."counterparty" IN (${Prisma.join(cpIn.map((v) => Prisma.sql`${v}`))})`);

  const itIn = splitList(f.itemIn);
  if (itIn.length) and.push(Prisma.sql`t."itemName" IN (${Prisma.join(itIn.map((v) => Prisma.sql`${v}`))})`);

  const party = f.party?.trim();
  if (party) and.push(Prisma.sql`t."partyKey" = ${party.toLowerCase()}`);

  const entity = f.entity?.trim();
  if (entity) and.push(Prisma.sql`t."entityKey" = ${entity}`);

  const el = f.eliminated?.trim();
  if (el === "1") and.push(Prisma.sql`t."eliminated" = TRUE`);
  if (el === "0") and.push(Prisma.sql`t."eliminated" = FALSE`);

  const mm = f.memo?.trim();
  if (mm) and.push(Prisma.sql`t."memo" ILIKE ${contains(mm)} ESCAPE '\\'`);

  // The one field that reaches the null-counterparty rows is memo, so free text ORs
  // across all three rather than making the reader guess which column holds the name.
  const q = f.q?.trim();
  if (q) {
    const p = contains(q);
    and.push(Prisma.sql`(t."memo" ILIKE ${p} ESCAPE '\\' OR t."counterparty" ILIKE ${p} ESCAPE '\\' OR t."itemName" ILIKE ${p} ESCAPE '\\')`);
  }

  if (f.from && !Number.isNaN(utcDay(f.from))) and.push(Prisma.sql`t."settledAt" >= ${new Date(utcDay(f.from))}`);
  if (f.to && !Number.isNaN(utcDay(f.to))) and.push(Prisma.sql`t."settledAt" < ${new Date(utcDay(f.to) + 86_400_000)}`);

  const lo = num(f.minAbs);
  if (lo !== null && lo > 0) and.push(Prisma.sql`ABS(t."amount") >= ${lo}`);
  const hi = num(f.maxAbs);
  if (hi !== null && hi > 0) and.push(Prisma.sql`ABS(t."amount") <= ${hi}`);
  const mq = num(f.minQty);
  if (mq !== null && mq > 0) and.push(Prisma.sql`t."qty" >= ${mq}`);

  const hour = f.hour?.trim();
  if (hour && /^\d{1,2}$/.test(hour)) and.push(Prisma.sql`EXTRACT(HOUR FROM t."settledAt") = ${Number(hour)}`);
  const dow = f.dow?.trim();
  if (dow && /^[0-6]$/.test(dow)) and.push(Prisma.sql`EXTRACT(DOW FROM t."settledAt") = ${Number(dow)}`);

  const hc = f.hasCounterparty?.trim();
  if (hc === "1") and.push(Prisma.sql`t."counterparty" IS NOT NULL`);
  if (hc === "0") and.push(Prisma.sql`t."counterparty" IS NULL`);

  return and;
}

/** The query string a `Facets` object becomes, for a link or an export URL. Blank
 *  and undefined values are dropped so a link never carries an empty predicate. */
export function facetParams(f: Facets, extra: Record<string, string | undefined> = {}): URLSearchParams {
  const p = new URLSearchParams();
  for (const k of FACET_KEYS) {
    const v = f[k];
    if (v && String(v).trim()) p.set(k, String(v));
  }
  for (const [k, v] of Object.entries(extra)) if (v) p.set(k, v);
  return p;
}

/** Human-readable summary of a cut, for the provenance drawer and page headers. */
export function describeFacets(f: Facets): string[] {
  const out: string[] = [];
  for (const k of FACET_KEYS) {
    const v = f[k];
    if (v && String(v).trim()) out.push(`${k} = ${v}`);
  }
  return out;
}
