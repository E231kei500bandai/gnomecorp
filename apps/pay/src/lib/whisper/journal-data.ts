import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { money, toMoneyString } from "@/lib/money";

/**
 * The Ledger: a journal over every WhisperTxn posting.
 *
 * Before this, the only postings rendered anywhere were the 50 most recent trades
 * on the Trade page, so 2,094 rows across SALARY, CAPITAL, INTERNAL and the two
 * transfer classes had no row-level view at all. That set holds the largest posting
 * in the estate (-2,719,964.11) and 41 percent of the money nobody could open.
 *
 * Everything here is raw SQL, both modes, for three reasons:
 *
 *   1. Prisma `contains` compiles to LIKE and does NOT escape its argument. Prod
 *      carries 152 counterparty values with a literal underscore and 41 with a
 *      literal percent, so an unescaped needle silently over-matches. Raw SQL gives
 *      ILIKE ... ESCAPE.
 *   2. One condition builder serves the page, the count, the rollup and the CSV, so
 *      the export cannot drift from the screen.
 *   3. SQL casts remove every Decimal and BigInt from the TS side. Nothing reaches
 *      the CSV writer that is not already a string, which is what keeps a Decimal
 *      from being JSON-stringified into a triple-quoted cell with its trailing cent
 *      dropped.
 *
 * Cost, measured on prod (19 MB table, all shared hit): a raw filtered page is 4 ms,
 * an unfiltered deep offset 12 ms, a memo ILIKE 14 to 34 ms, and the worst realistic
 * page (rollup, deep offset, page plus count) about 58 ms. Growth is roughly 380
 * rows/day, so pg_trgm is the escape hatch past about 250k rows. It is deliberately
 * not installed.
 */

const PAGE_SIZE = 50;
const CSV_BATCH = 5000;

export const JOURNAL_CLASSES = [
  "TRADE_SALE",
  "TRADE_BUY",
  "SALARY",
  "INTERNAL",
  "CAPITAL",
  "TRANSFER_OUT",
  "TRANSFER_IN",
] as const;

export const JOURNAL_TRADE_KINDS = ["SHOP_SALE", "PROCUREMENT", "SHOP_INTAKE", "LIQUIDATION"] as const;

export const JOURNAL_SORTS = ["time", "amount", "account", "class", "counterparty", "item", "qty", "posting"] as const;
export const ROLLUP_SORTS = ["time", "amount", "account", "class", "item", "qty", "frags"] as const;
export const SESSION_SORTS = ["time", "amount", "item", "qty", "frags", "counterparty"] as const;

/** raw = one posting per row; events = same-second fragments of one fill;
 *  sessions = consecutive trades with the same party for the same item. */
export type Grain = "raw" | "events" | "sessions";
export const GRAINS: readonly Grain[] = ["raw", "events", "sessions"];
export const parseGrain = (v: string | undefined): Grain =>
  v === "events" || v === "sessions" ? v : "raw";
export type JournalSort = (typeof JOURNAL_SORTS)[number];
export type SortDir = "asc" | "desc";

export interface JournalFilters {
  account?: string;
  cls?: string;
  tradeKind?: string;
  counterparty?: string;
  item?: string;
  memo?: string;
  from?: string; // YYYY-MM-DD, inclusive
  to?: string; // YYYY-MM-DD, inclusive of the whole day
}

export const FILTER_KEYS = ["account", "cls", "tradeKind", "counterparty", "item", "memo", "from", "to"] as const;

export interface JournalRow {
  id: string; // React key. cuid in raw mode; "g" + groupKey in rollup mode
  groupKey: string;
  accountId: string;
  accountLabel: string;
  postingId: string;
  txnId: string | null; // null in rollup mode when the group mixes txnIds
  settledAt: string; // ISO 8601
  cls: string;
  tradeKind: string | null;
  amount: string; // signed, exactly 2dp
  counterparty: string | null;
  counterpartyCount: number;
  itemName: string | null;
  qty: number | null;
  unitPrice: string | null; // 6dp, NOT money-formatted
  memo: string | null;
  memoCount: number;
  pluginSystem: string | null;
  initiatorUuid: string | null;
  frags: number;
}

export interface JournalPage {
  rows: JournalRow[];
  total: number; // rows in raw mode, GROUPS in rollup mode
  page: number; // clamped
  pageSize: number;
  totalPages: number;
  sort: JournalSort;
  dir: SortDir;
  rollup: boolean;
  grain: Grain;
  gapSeconds: number;
}

// --- filters --------------------------------------------------------------------

/** LIKE metacharacters are literal here. Without this, a search for a counterparty
 *  containing an underscore matches any character in that position. */
function likeLiteral(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}
const contains = (s: string) => `%${likeLiteral(s)}%`;
const utcDay = (s: string) => Date.parse(`${s}T00:00:00.000Z`);

/**
 * The filter conditions, as a list rather than a WHERE clause, so each caller can
 * splice them into its own query without a "did I already open the WHERE" branch.
 *
 * Every branch guards on a non-empty trimmed value. An empty string must never reach
 * the query: the GET form serialises blank fields, so a bare Filter click arrives as
 * `?counterparty=&item=`, and `counterparty ILIKE '%%'` is both a full scan and a
 * silent exclusion of every null-counterparty row, which is the set this wave exists
 * to expose.
 *
 * Unknown enum values drop their clause rather than erroring, matching the sort
 * whitelist posture elsewhere in the admin.
 */
export function journalConditions(f: JournalFilters): Prisma.Sql[] {
  const and: Prisma.Sql[] = [];

  const acct = f.account?.trim();
  if (acct && /^\d{1,9}$/.test(acct)) and.push(Prisma.sql`t."accountId" = ${Number(acct)}`);

  const cls = f.cls?.trim();
  if (cls && (JOURNAL_CLASSES as readonly string[]).includes(cls)) and.push(Prisma.sql`t."class" = ${cls}`);

  const tk = f.tradeKind?.trim();
  if (tk && (JOURNAL_TRADE_KINDS as readonly string[]).includes(tk)) and.push(Prisma.sql`t."tradeKind" = ${tk}`);

  const cp = f.counterparty?.trim();
  if (cp) and.push(Prisma.sql`t."counterparty" ILIKE ${contains(cp)} ESCAPE '\\'`);

  const it = f.item?.trim();
  if (it) and.push(Prisma.sql`t."itemName" ILIKE ${contains(it)} ESCAPE '\\'`);

  const mm = f.memo?.trim();
  if (mm) and.push(Prisma.sql`t."memo" ILIKE ${contains(mm)} ESCAPE '\\'`);

  if (f.from && !Number.isNaN(utcDay(f.from))) and.push(Prisma.sql`t."settledAt" >= ${new Date(utcDay(f.from))}`);
  // `to` is inclusive of its whole day.
  if (f.to && !Number.isNaN(utcDay(f.to))) and.push(Prisma.sql`t."settledAt" < ${new Date(utcDay(f.to) + 86_400_000)}`);

  return and;
}

const whereOf = (conds: Prisma.Sql[]): Prisma.Sql =>
  conds.length ? Prisma.sql`WHERE ${Prisma.join(conds, " AND ")}` : Prisma.empty;

// --- ordering -------------------------------------------------------------------

const RAW_SORT: Record<JournalSort, string> = {
  time: `t."settledAt"`,
  amount: `t."amount"`,
  account: `t."accountId"`,
  class: `t."class"`,
  counterparty: `t."counterparty"`,
  item: `t."itemName"`,
  qty: `t."qty"`,
  posting: `t."postingId"`,
};

const ROLLUP_SORT: Record<string, string> = {
  time: `t."settledAt"`,
  amount: `SUM(t."amount")`,
  account: `t."accountId"`,
  class: `t."class"`,
  item: `t."itemName"`,
  qty: `SUM(t."qty")`,
  frags: `COUNT(*)`,
};

// Postgres defaults to NULLS FIRST on DESC, so a descending counterparty sort would
// otherwise open on 642 blank rows.
const NULLABLE_SORTS = new Set<string>(["counterparty", "item", "qty"]);

/**
 * postingId is the only safe tiebreak. 14,534 of 22,505 rows share their settledAt
 * with another row and, at 50 per page, 181 of 450 page boundaries fall inside a
 * tie, so an untiebroken OFFSET page can show a row twice or skip it entirely.
 * postingId order is identical to (settledAt, postingId) order across the whole
 * table, and the pair is unique. `id` is unique but not chronological, so it is the
 * React key and never the tiebreak.
 */
function rawOrderBy(sort: JournalSort, dir: SortDir): Prisma.Sql {
  const d = dir === "asc" ? "ASC" : "DESC";
  const nulls = NULLABLE_SORTS.has(sort) ? " NULLS LAST" : "";
  return Prisma.raw(`ORDER BY ${RAW_SORT[sort]} ${d}${nulls}, t."postingId" ${d}`);
}

function rollupOrderBy(sort: string, dir: SortDir): Prisma.Sql {
  const d = dir === "asc" ? "ASC" : "DESC";
  const nulls = NULLABLE_SORTS.has(sort) ? " NULLS LAST" : "";
  const col = ROLLUP_SORT[sort] ?? ROLLUP_SORT.time;
  return Prisma.raw(`ORDER BY ${col} ${d}${nulls}, MIN(t."postingId") ${d}`);
}

/**
 * The rollup group key, gated.
 *
 * Collapsing same-second fragments into one economic event is right for trades: 41
 * percent of trade postings are fragments of a larger fill. It is WRONG for
 * everything else, because on non-trade rows itemName and unitPrice are both null,
 * so the key degenerates to (accountId, settledAt, class) and merges unrelated
 * postings. Ungated, prod collapses a -37,009.51 vault withdrawal against a
 * +36,859.51 deposit at the same second into a single -150.00 line, eight times, and
 * merges two separate +100.00 payments into one +200.00 line, losing a posting from
 * the audit trail.
 *
 * The sixth term is NULL on every trade row (inert) and the unique postingId on
 * every other row (each is its own group). Verified: ungated 14,164 groups, gated
 * 14,173, with the non-trade side 2,094 groups from 2,094 rows.
 */
const ROLLUP_GROUP = Prisma.raw(
  `GROUP BY t."accountId", t."settledAt", t."class", t."itemName", t."unitPrice",
            CASE WHEN t."class" IN ('TRADE_SALE','TRADE_BUY') THEN NULL ELSE t."postingId" END`,
);

/** Session gap tolerance, in seconds. */
export const DEFAULT_GAP_SECONDS = 60;

/**
 * The session grain: consecutive trades of the same item with the same counterparty
 * on the same side, collapsed into the visit they actually were.
 *
 * The event rollup keys on an identical settledAt, which only catches fragments of a
 * single fill. A person standing at a sign buying across a minute produces several
 * events and reads as several trades. Measured on prod: 21,384 keyed trade rows
 * collapse to 4,354 sessions at a 60s tolerance, 4,144 at 5min, 4,059 at 15min and
 * 3,939 at 60min. Almost all the grouping happens inside the first minute, and
 * stretching to an hour merges only a further 9.5% while risking the merger of two
 * genuinely separate visits, so 60s is the default and the tolerance is a parameter
 * rather than a constant.
 *
 * Classic gap-and-island: a boundary flag where the gap exceeds the tolerance, a
 * running sum of those flags as the island id.
 */
function sessionSql(where: Prisma.Sql, gapSeconds: number): Prisma.Sql {
  return Prisma.sql`
    WITH scoped AS (
      SELECT t.*, a."label" AS account_label
      FROM "WhisperTxn" t
      LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
      ${where}
      -- Trade rows only. A session is "the same person at the same sign", which is
      -- meaningless without an item and a side: on a non-trade row both are null, so
      -- the partition would degenerate to counterparty alone and merge unrelated
      -- salary or transfer postings into one row.
      ${where === Prisma.empty ? Prisma.sql`WHERE` : Prisma.sql`AND`} t."tradeKind" IS NOT NULL
    ),
    flagged AS (
      SELECT *,
        CASE WHEN LAG("settledAt") OVER w IS NULL
                  OR "settledAt" - LAG("settledAt") OVER w > ${`${gapSeconds} seconds`}::interval
             THEN 1 ELSE 0 END AS boundary
      FROM scoped
      WINDOW w AS (PARTITION BY "accountId", "itemName", counterparty, "tradeKind" ORDER BY "settledAt")
    ),
    islands AS (
      SELECT *, SUM(boundary) OVER (
        PARTITION BY "accountId", "itemName", counterparty, "tradeKind" ORDER BY "settledAt"
      ) AS island
      FROM flagged
    )
    SELECT MIN("postingId")::text AS "groupKey",
           "accountId"::int AS "accountId",
           MIN(account_label) AS "accountLabel",
           MIN("settledAt") AS "settledAt",
           MIN("class") AS "cls",
           "itemName",
           MIN("unitPrice")::text AS "unitPrice",
           COUNT(*)::int AS "frags",
           SUM(amount)::numeric(18,2)::text AS "amount",
           SUM(qty)::int AS "qty",
           "tradeKind",
           1::int AS "counterpartyCount",
           counterparty,
           COUNT(DISTINCT memo)::int AS "memoCount",
           MIN(memo) AS "memo",
           CASE WHEN COUNT(DISTINCT "txnId") = 1 THEN MIN("txnId")::text END AS "txnId",
           MIN("pluginSystem") AS "pluginSystem",
           MIN("initiatorUuid") AS "initiatorUuid",
           '' AS "id"
    FROM islands
    GROUP BY "accountId", "itemName", counterparty, "tradeKind", island
  `;
}

// --- page -----------------------------------------------------------------------

interface RawRow {
  id: string;
  accountId: number;
  accountLabel: string | null;
  postingId: string;
  txnId: string | null;
  settledAt: Date;
  cls: string;
  tradeKind: string | null;
  amount: string;
  counterparty: string | null;
  itemName: string | null;
  qty: number | null;
  unitPrice: string | null;
  memo: string | null;
  pluginSystem: string | null;
  initiatorUuid: string | null;
  counterpartyCount?: number;
  memoCount?: number;
  frags?: number;
  groupKey?: string;
}

function mapRow(r: RawRow, rollup: boolean): JournalRow {
  const groupKey = rollup ? (r.groupKey ?? r.postingId) : r.postingId;
  return {
    id: rollup ? `g${groupKey}` : r.id,
    groupKey,
    accountId: String(r.accountId),
    accountLabel: r.accountLabel ?? String(r.accountId),
    postingId: groupKey,
    txnId: r.txnId,
    settledAt: r.settledAt.toISOString(),
    cls: r.cls,
    tradeKind: r.tradeKind,
    // Already "-2719964.11" from the ::text cast; normalised so the estate money
    // rule holds on the display path.
    amount: toMoneyString(money(r.amount)),
    counterparty: r.counterparty,
    counterpartyCount: r.counterpartyCount ?? (r.counterparty == null ? 0 : 1),
    itemName: r.itemName,
    qty: r.qty,
    // NEVER money-formatted: unitPrice is Decimal(18,6), 791 prod rows need more
    // than 2dp and 28 would round to 0.00, which is the banned zero fallback
    // arriving through a helper that looks correct.
    unitPrice: r.unitPrice,
    memo: r.memo,
    memoCount: r.memoCount ?? (r.memo == null ? 0 : 1),
    pluginSystem: r.pluginSystem,
    initiatorUuid: r.initiatorUuid,
    frags: r.frags ?? 1,
  };
}

export async function getJournalPage(opts: {
  filters?: JournalFilters;
  page?: number;
  sort?: string;
  dir?: string;
  rollup?: boolean;
  grain?: Grain;
  gapSeconds?: number;
  pageSize?: number;
}): Promise<JournalPage> {
  // `rollup` is the original boolean and still works; `grain` supersedes it.
  const grain: Grain = opts.grain ?? (opts.rollup ? "events" : "raw");
  const rollup = grain !== "raw";
  const gapSeconds = Math.min(3600, Math.max(1, Math.floor(opts.gapSeconds ?? DEFAULT_GAP_SECONDS)));
  const valid: readonly string[] =
    grain === "sessions" ? SESSION_SORTS : grain === "events" ? ROLLUP_SORTS : JOURNAL_SORTS;
  const sort = (valid.includes(opts.sort ?? "") ? opts.sort! : "time") as JournalSort;
  const dir: SortDir = opts.dir === "asc" ? "asc" : "desc";
  const pageSize = opts.pageSize ?? PAGE_SIZE;
  const conds = journalConditions(opts.filters ?? {});
  const where = whereOf(conds);

  // Count, clamp, then skip. Without the clamp, ?page=9999 renders an empty table
  // with a live Prev link and takes thousands of clicks to reach real data.
  const countSql =
    grain === "sessions"
      ? Prisma.sql`SELECT COUNT(*)::int AS n FROM (${sessionSql(where, gapSeconds)}) s`
      : grain === "events"
        ? Prisma.sql`SELECT COUNT(*)::int AS n FROM (SELECT 1 FROM "WhisperTxn" t ${where} ${ROLLUP_GROUP}) g`
        : Prisma.sql`SELECT COUNT(*)::int AS n FROM "WhisperTxn" t ${where}`;
  const [{ n: total }] = await prisma.$queryRaw<{ n: number }[]>(countSql);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, opts.page ?? 1), totalPages);
  const skip = (page - 1) * pageSize;

  const sessionOrder = Prisma.raw(
    `ORDER BY ${({ time: '"settledAt"', amount: '"amount"::numeric', item: '"itemName"', qty: '"qty"', frags: '"frags"', counterparty: "counterparty" } as Record<string, string>)[sort] ?? '"settledAt"'} ${dir === "asc" ? "ASC" : "DESC"} NULLS LAST, "groupKey"::bigint ${dir === "asc" ? "ASC" : "DESC"}`,
  );

  const sql = grain === "sessions"
    ? Prisma.sql`SELECT * FROM (${sessionSql(where, gapSeconds)}) s ${sessionOrder} OFFSET ${skip} LIMIT ${pageSize}`
    : rollup
    ? Prisma.sql`
        SELECT MIN(t."postingId")::text AS "groupKey",
               t."accountId"::int AS "accountId",
               MIN(a."label") AS "accountLabel",
               t."settledAt" AS "settledAt",
               t."class" AS "cls",
               t."itemName",
               t."unitPrice"::text AS "unitPrice",
               COUNT(*)::int AS "frags",
               SUM(t."amount")::numeric(18,2)::text AS "amount",
               SUM(t."qty")::int AS "qty",
               MIN(t."tradeKind") AS "tradeKind",
               COUNT(DISTINCT t."counterparty")::int AS "counterpartyCount",
               MIN(t."counterparty") AS "counterparty",
               COUNT(DISTINCT t."memo")::int AS "memoCount",
               MIN(t."memo") AS "memo",
               CASE WHEN COUNT(DISTINCT t."txnId") = 1 THEN MIN(t."txnId")::text END AS "txnId",
               MIN(t."pluginSystem") AS "pluginSystem",
               MIN(t."initiatorUuid") AS "initiatorUuid",
               '' AS "id"
        FROM "WhisperTxn" t
        LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
        ${where}
        ${ROLLUP_GROUP}
        ${rollupOrderBy(sort, dir)}
        OFFSET ${skip} LIMIT ${pageSize}`
    : Prisma.sql`
        SELECT t."id",
               t."accountId"::int AS "accountId",
               a."label" AS "accountLabel",
               t."postingId"::text AS "postingId",
               t."txnId"::text AS "txnId",
               t."settledAt" AS "settledAt",
               t."class" AS "cls",
               t."tradeKind" AS "tradeKind",
               t."amount"::text AS "amount",
               t."counterparty",
               t."itemName",
               t."qty",
               t."unitPrice"::text AS "unitPrice",
               t."memo",
               t."pluginSystem",
               t."initiatorUuid"
        FROM "WhisperTxn" t
        LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
        ${where}
        ${rawOrderBy(sort, dir)}
        OFFSET ${skip} LIMIT ${pageSize}`;

  const rows = await prisma.$queryRaw<RawRow[]>(sql);
  return { rows: rows.map((r) => mapRow(r, rollup)), total, page, pageSize, totalPages, sort, dir, rollup, grain, gapSeconds };
}

// --- detail ---------------------------------------------------------------------

export interface PostingDetail {
  head: JournalRow;
  fragments: JournalRow[];
  otherLeg: { accountId: string; accountLabel: string; postingId: string; amount: string } | null;
}

const POSTING_RE = /^\d{1,19}$/;

const DETAIL_COLS = Prisma.raw(`
  t."id",
  t."accountId"::int AS "accountId",
  a."label" AS "accountLabel",
  t."postingId"::text AS "postingId",
  t."txnId"::text AS "txnId",
  t."settledAt" AS "settledAt",
  t."class" AS "cls",
  t."tradeKind" AS "tradeKind",
  t."amount"::text AS "amount",
  t."counterparty",
  t."itemName",
  t."qty",
  t."unitPrice"::text AS "unitPrice",
  t."memo",
  t."pluginSystem",
  t."initiatorUuid"
`);

/**
 * One posting, plus its same-second siblings and the other leg of its transfer.
 *
 * Both keys are regex-guarded before reaching BigInt. BigInt("abc") throws,
 * BigInt("") silently returns 0n and BigInt("0x10") silently returns 16n, so an
 * unguarded hand-edited URL is a 500 on the whole page rather than a missing panel.
 * A bad key returns null and the panel simply does not render.
 */
export async function getPostingDetail(
  account: string | undefined,
  posting: string | undefined,
  rollup: boolean,
): Promise<PostingDetail | null> {
  if (!account || !posting || !/^\d{1,9}$/.test(account) || !POSTING_RE.test(posting)) return null;
  const accountId = Number(account);
  const postingId = BigInt(posting);

  const head = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    SELECT ${DETAIL_COLS} FROM "WhisperTxn" t
    LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
    WHERE t."accountId" = ${accountId} AND t."postingId" = ${postingId}
  `);
  if (head.length === 0) return null;
  const h = head[0];

  const isTrade = h.cls === "TRADE_SALE" || h.cls === "TRADE_BUY";
  // IS NOT DISTINCT FROM, because itemName and unitPrice are nullable and plain
  // equality drops exactly the rows a fragment group needs.
  const fragments = rollup
    ? await prisma.$queryRaw<RawRow[]>(Prisma.sql`
        SELECT ${DETAIL_COLS} FROM "WhisperTxn" t
        LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
        WHERE t."accountId" = ${accountId}
          AND t."settledAt" = ${h.settledAt}
          AND t."class" = ${h.cls}
          AND t."itemName" IS NOT DISTINCT FROM ${h.itemName}
          AND t."unitPrice"::text IS NOT DISTINCT FROM ${h.unitPrice}
          AND (${isTrade} OR t."postingId" = ${postingId})
        ORDER BY t."postingId" ASC`)
    : head;

  // By txnId AND a different account, never txnId alone: 115 txnIds appear twice,
  // each being the two legs of one intra-estate transfer.
  let otherLeg: PostingDetail["otherLeg"] = null;
  if (h.txnId) {
    const legs = await prisma.$queryRaw<{ accountId: number; label: string | null; postingId: string; amount: string }[]>(
      Prisma.sql`
        SELECT t."accountId"::int AS "accountId", a."label", t."postingId"::text AS "postingId", t."amount"::text AS "amount"
        FROM "WhisperTxn" t
        LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
        WHERE t."txnId" = ${BigInt(h.txnId)} AND t."accountId" <> ${accountId}
        LIMIT 1`,
    );
    if (legs.length > 0) {
      otherLeg = {
        accountId: String(legs[0].accountId),
        accountLabel: legs[0].label ?? String(legs[0].accountId),
        postingId: legs[0].postingId,
        amount: toMoneyString(money(legs[0].amount)),
      };
    }
  }

  return { head: mapRow(h, false), fragments: fragments.map((r) => mapRow(r, false)), otherLeg };
}

// --- csv ------------------------------------------------------------------------

const HEADERS = [
  "settledAt", "accountId", "accountLabel", "postingId", "txnId", "amount", "class", "tradeKind",
  "counterparty", "counterpartyUuid", "itemName", "qty", "unitPrice", "pluginSystem", "initiatorUuid", "memo",
] as const;

/** Text cell: quoted, inner quotes doubled, spreadsheet formula neutralised. No prod
 *  row needs the guard today, but every one of these columns is player-authored text
 *  arriving from the feed every 5 minutes. */
function q(v: string | null): string {
  const s = v ?? "";
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** Numeric cell: unquoted, so a spreadsheet types it as a number. */
function n(v: string | number | null): string {
  return v == null ? "" : String(v);
}

interface CsvRow extends RawRow {
  counterpartyUuid: string | null;
}

function toLine(r: CsvRow): string {
  return [
    q(r.settledAt.toISOString()),
    n(r.accountId),
    q(r.accountLabel),
    n(r.postingId),
    n(r.txnId),
    n(r.amount), // already -?\d+\.\d{2} from ::text
    q(r.cls),
    q(r.tradeKind),
    q(r.counterparty),
    q(r.counterpartyUuid),
    q(r.itemName),
    n(r.qty),
    n(r.unitPrice), // 6dp
    q(r.pluginSystem),
    q(r.initiatorUuid),
    q(r.memo),
  ].join(",");
}

/**
 * Raw fragments only, ordered by postingId ascending. Deliberately NOT the screen's
 * ordering or rollup state: this is the audit-truth sequence, it makes the export
 * keyset-pageable against a table the poller appends to every 5 minutes (so the file
 * is a consistent snapshot rather than an OFFSET walk that can duplicate or skip),
 * and a spreadsheet can pivot to events. There is no row cap; a truncated journal
 * export is an evidence-integrity failure.
 */
export async function* journalCsvLines(f: JournalFilters): AsyncGenerator<string> {
  const conds = journalConditions(f);
  const [{ hi }] = await prisma.$queryRaw<{ hi: bigint | null }[]>(
    Prisma.sql`SELECT MAX(t."postingId") AS hi FROM "WhisperTxn" t ${whereOf(conds)}`,
  );

  // BOM so Excel reads UTF-8 rather than a legacy codepage; CRLF per RFC 4180.
  yield "\uFEFF" + HEADERS.map(q).join(",") + "\r\n";
  if (hi == null) return;

  let cursor = 0n;
  for (let guard = 0; guard < 1000; guard++) {
    const paged = [...conds, Prisma.sql`t."postingId" > ${cursor}`, Prisma.sql`t."postingId" <= ${hi}`];
    const batch = await prisma.$queryRaw<CsvRow[]>(Prisma.sql`
      SELECT ${DETAIL_COLS}, t."counterpartyUuid"
      FROM "WhisperTxn" t
      LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
      ${whereOf(paged)}
      ORDER BY t."postingId" ASC LIMIT ${CSV_BATCH}
    `);
    if (batch.length === 0) return;
    for (const r of batch) yield toLine(r) + "\r\n";
    cursor = BigInt(batch[batch.length - 1].postingId);
    if (batch.length < CSV_BATCH) return;
  }
}
