import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { money, toMoneyString, type Money } from "@/lib/money";
import { facetConditions, type Facets } from "./facets";
import { cellState, inlineLiterals, type CellState, type Measure } from "./measures";
import { shareOf, tailOf, type Tail } from "./rowset";
import type { Grain as WindowGrain, WhisperWindow } from "./window";

/**
 * Rank and cross-tab over the posting fact, on any dimension the corpus can key.
 *
 * This is the surface that removes the reason to drop to psql. Every other page
 * answers a question someone anticipated; this one composes a question nobody did,
 * from the same facet grammar the Ledger already speaks, so a cut and its rows are
 * always one click apart.
 *
 * The measures come from the registry rather than being restated here. A local map of
 * SQL fragments carried no additive flag, no perspective and no drill, so nothing
 * stopped this surface from summing a distinct count across rows.
 *
 * Deliberately NOT a general query compiler. The dimensions are enumerated because
 * the corpus has exactly these that can be honestly keyed, and a free-form engine
 * would buy a class of question nobody asks and a class of blowup everybody hits.
 */

/**
 * `sql` groups and displays. `valueSql` is what the Ledger would need to filter by,
 * which differs on account (label shown, numeric id filtered) and is absent on the
 * derived dimensions no facet covers. A row without a `valueSql` simply does not
 * offer a drill, rather than offering one that lands on an empty table.
 */
export const DIMENSIONS = {
  class: { label: "Class", sql: `t."class"`, param: "cls", valueSql: `t."class"` },
  subclass: { label: "Subclass", sql: `COALESCE(t."subclass", '(none)')`, param: "subclass", valueSql: `t."subclass"` },
  tradeKind: { label: "Trade kind", sql: `COALESCE(t."tradeKind", '(non-trade)')`, param: "tradeKind", valueSql: `t."tradeKind"` },
  account: { label: "Account", sql: `COALESCE(a."label", t."accountId"::text)`, param: "account", valueSql: `t."accountId"::text` },
  counterparty: { label: "Counterparty", sql: `COALESCE(t."counterparty", '(none)')`, param: "counterparty", valueSql: `t."counterparty"` },
  // Resolved identity. Ranking by counterparty spreads one firm across every payout id
  // it was ever named through; ranking by party does not.
  party: { label: "Party", sql: `COALESCE(t."partyKey", '(none)')`, param: "party", valueSql: `t."partyKey"` },
  entity: { label: "Estate entity", sql: `COALESCE(t."entityKey", '(external)')`, param: "entity", valueSql: `t."entityKey"` },
  item: { label: "Item", sql: `COALESCE(t."itemName", '(none)')`, param: "item", valueSql: `t."itemName"` },
  plugin: { label: "Plugin", sql: `COALESCE(t."pluginSystem", '(none)')`, param: "pluginSystem", valueSql: `t."pluginSystem"` },
  ruleKey: { label: "Rule", sql: `COALESCE(t."ruleKey", '(none)')`, param: "ruleKey", valueSql: `t."ruleKey"` },
  classVersion: { label: "Rule version", sql: `t."classVersion"::text`, param: "classVersion", valueSql: `t."classVersion"::text` },
  day: { label: "Day", sql: `to_char(t."settledAt", 'YYYY-MM-DD')`, param: "day", valueSql: `to_char(t."settledAt", 'YYYY-MM-DD')` },
  month: { label: "Month", sql: `to_char(t."settledAt", 'YYYY-MM')` },
  hour: { label: "Hour of day", sql: `to_char(t."settledAt", 'HH24')`, param: "hour", valueSql: `to_char(t."settledAt", 'HH24')` },
  dow: { label: "Day of week", sql: `to_char(t."settledAt", 'Dy')`, param: "dow", valueSql: `EXTRACT(DOW FROM t."settledAt")::int::text` },
} as const satisfies Record<string, { label: string; sql: string; param?: string; valueSql?: string }>;

export type DimensionKey = keyof typeof DIMENSIONS;
export const DIMENSION_KEYS = Object.keys(DIMENSIONS) as DimensionKey[];
export const isDimension = (v: string | undefined): v is DimensionKey =>
  !!v && (DIMENSION_KEYS as string[]).includes(v);

const dimMeta = (k: DimensionKey) => DIMENSIONS[k] as { label: string; sql: string; param?: string; valueSql?: string };

/** Column axis cap. A counterparty axis alone is over a thousand values, which is a
 *  wall of columns rather than a cross-tab. Everything past the cap folds into a
 *  residual that foots. */
const MAX_COLS = 24;
const MAX_ROWS = 200;
const MAX_LINES = 6;

export interface RankRow {
  key: string;
  value: string;
  share: string | null;
  postings: number;
  /** The Ledger filter that reproduces this row, or null when the dimension has no
   *  facet behind it. */
  drill: { param: string; value: string } | null;
}

export interface RankResult {
  kind: "rank";
  dimension: DimensionKey;
  measure: Measure;
  rows: RankRow[];
  total: CellState;
  /** Sum of absolute per-group values: the denominator behind `share`. Null when the
   *  measure is not addable, where a share of a total has no meaning. */
  magnitude: string | null;
  tail: Tail | null;
  sql: string;
}

export interface PivotResult {
  kind: "pivot";
  rowDim: DimensionKey;
  colDim: DimensionKey;
  measure: Measure;
  cols: string[];
  colsTruncated: boolean;
  rowsTruncated: boolean;
  rows: { key: string; cells: (string | null)[]; total: CellState }[];
  colTotals: CellState[];
  grand: CellState;
  sql: string;
}

export interface SeriesResult {
  kind: "series";
  measure: Measure;
  bucket: WindowGrain;
  splitBy: DimensionKey | null;
  labels: string[];
  lines: { key: string; values: (number | null)[]; total: CellState }[];
  sql: string;
}

const S = (d: Money) => toMoneyString(d);

/** Non-money measures keep their own precision. Forcing a unit price through the 2dp
 *  money formatter would round 791 prod rows and flatten 28 of them to 0.00, which is
 *  the banned zero fallback arriving through a helper that looks correct. */
function fmt(m: Measure, raw: string | null): string | null {
  if (raw === null) return null;
  if (m.unit === "MONEY") return S(money(raw));
  if (m.unit === "UNIT_PRICE") return Number(raw).toFixed(6);
  return String(Math.round(Number(raw)));
}

function scoped(w: WhisperWindow, f: Facets, m: Measure): Prisma.Sql {
  const conds = [
    Prisma.sql`t."settledAt" >= ${w.start}`,
    Prisma.sql`t."settledAt" < ${w.end}`,
    ...(m.scope?.() ?? []),
    ...facetConditions(f),
  ];
  return Prisma.sql`WHERE ${Prisma.join(conds, " AND ")}`;
}

/**
 * The exact query behind a figure, with literals inlined, so it can be pasted into
 * psql without reconstructing anything.
 *
 * The group expressions arrive as a LIST, never as one pre-joined string. Counting
 * commas to work out how many there are is wrong the moment an expression contains
 * one of its own: `to_char(t."settledAt", 'YYYY-MM-DD')` reads as two columns, so the
 * emitted statement grouped by the aggregate and Postgres rejected it.
 */
export function sqlOf(
  w: WhisperWindow,
  f: Facets,
  m: Measure,
  groupBy: string[],
  opts: { order?: "measure" | "key"; limit?: number } = {},
): string {
  const n = groupBy.length;
  const select = groupBy.map((g, i) => (n === 1 ? `${g} AS key` : `${g} AS key${i + 1}`)).join(",\n       ");
  const groupList = groupBy.map((_, i) => i + 1).join(", ");
  const order =
    opts.order === "measure"
      ? `\nORDER BY ${n + 1} DESC NULLS LAST`
      : opts.order === "key"
        ? "\nORDER BY 1"
        : "";
  const limit = opts.limit ? `\nLIMIT ${opts.limit}` : "";
  return inlineLiterals(Prisma.sql`
SELECT ${Prisma.raw(select)},
       (${Prisma.raw(m.expr!)}) AS ${Prisma.raw(`"${m.id}"`)}
FROM "WhisperTxn" t
LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
${scoped(w, f, m)}
GROUP BY ${Prisma.raw(groupList)}${Prisma.raw(order)}${Prisma.raw(limit)}`);
}

const BUCKET_SQL: Record<WindowGrain, string> = {
  day: `to_char(t."settledAt", 'YYYY-MM-DD')`,
  // date_trunc('week') is Monday-based, matching the ISO week start the window axis
  // uses, so the two key spaces are the same strings.
  week: `to_char(date_trunc('week', t."settledAt"), 'YYYY-MM-DD')`,
  month: `to_char(t."settledAt", 'YYYY-MM')`,
};

/** The group-by expression each form uses, so the screen and the SQL route build the
 *  same statement from the same place rather than each writing their own. */
export function exploreGroupBy(
  w: WhisperWindow,
  form: "rank" | "pivot" | "series",
  dim: DimensionKey,
  col: DimensionKey,
  split: DimensionKey | null,
): { groupBy: string[]; order: "measure" | "key" | undefined } {
  if (form === "pivot") return { groupBy: [dimMeta(dim).sql, dimMeta(col).sql], order: undefined };
  if (form === "series") {
    const b = BUCKET_SQL[w.grain];
    return { groupBy: split ? [b, dimMeta(split).sql] : [b], order: "key" };
  }
  return { groupBy: [dimMeta(dim).sql], order: "measure" };
}

// --- rank -------------------------------------------------------------------------

/** A single dimension ranked by a measure, with a footing tail. */
export async function getRank(
  w: WhisperWindow,
  f: Facets,
  dimension: DimensionKey,
  m: Measure,
  limit = 25,
): Promise<RankResult> {
  const dim = dimMeta(dimension);

  const rows = await prisma.$queryRaw<{ key: string; fval: string | null; value: string | null; postings: number }[]>(Prisma.sql`
    SELECT ${Prisma.raw(dim.sql)} AS key,
           ${dim.valueSql ? Prisma.raw(`MIN(${dim.valueSql})`) : Prisma.sql`NULL`} AS fval,
           (${Prisma.raw(m.expr!)})::numeric(24,6)::text AS value,
           COUNT(*)::int AS postings
    FROM "WhisperTxn" t
    LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
    ${scoped(w, f, m)}
    GROUP BY 1
    ORDER BY ABS(${Prisma.raw(m.expr!)}) DESC NULLS LAST
    LIMIT ${Math.min(MAX_ROWS, limit)}
  `);

  // The total is ALWAYS computed over the base rows, never by summing the groups. For
  // an additive measure the two agree; for a distinct count they do not, and summing
  // per-day distinct counterparties gives 2,095 against a true 1,137.
  const [agg] = await prisma.$queryRaw<{ total: string | null; magnitude: string | null; n: number }[]>(Prisma.sql`
    SELECT (SELECT (${Prisma.raw(m.expr!)})::numeric(24,6)::text
            FROM "WhisperTxn" t
            LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
            ${scoped(w, f, m)}) AS total,
           SUM(ABS(v))::numeric(24,6)::text AS magnitude,
           COUNT(*)::int AS n
    FROM (
      SELECT (${Prisma.raw(m.expr!)}) AS v
      FROM "WhisperTxn" t
      LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
      ${scoped(w, f, m)}
      GROUP BY ${Prisma.raw(dim.sql)}
    ) g
  `);

  const totalFmt = fmt(m, agg?.total ?? null);
  // A total over the base rows is always honest, even for a distinct count, because
  // it is recomputed rather than summed. That is exactly what the additive rule asks
  // for: refuse the subtotal, recompute at the total.
  const total = cellState(m, totalFmt);
  // Share divides by the sum of absolute per-group values, not the signed total.
  // Against a net total that cancels, the top counterparty row read 2,070 percent.
  const denom = m.additive ? fmt(m, agg?.magnitude ?? "0") : null;
  const shown = rows.reduce((acc, r) => acc.plus(money(r.value ?? "0")), money(0));

  return {
    kind: "rank",
    dimension,
    measure: m,
    total,
    magnitude: denom,
    rows: rows.map((r) => ({
      key: r.key,
      value: fmt(m, r.value) ?? "",
      share: denom ? shareOf(r.value ?? "0", denom) : null,
      postings: r.postings,
      // No drill on a null value: the '(none)' bucket IS the null rows, and every
      // facet is a positive match, so the link would return the whole set rather
      // than the bucket the reader clicked.
      drill: dim.param && r.fval !== null ? { param: dim.param, value: r.fval } : null,
    })),
    // A tail TOTAL is a sum of groups, which a non-additive measure forbids. The row
    // count is still honest, so the surface renders the count without the figure.
    tail: m.additive && totalFmt !== null ? tailOf(rows.length, S(shown), agg.n, totalFmt) : null,
    sql: sqlOf(w, f, m, [dim.sql], { order: "measure", limit: Math.min(MAX_ROWS, limit) }),
  };
}

// --- pivot ------------------------------------------------------------------------

/**
 * Two dimensions crossed.
 *
 * Both axes are capped, and both fold their overflow into a residual line rather than
 * slicing it off: a cross-tab that silently drops rows or columns leaves the visible
 * grid short of the grand total with nothing saying why.
 *
 * For a non-additive measure there is no honest residual and no honest total, because
 * both are sums of groups. Those cells refuse instead. The individual cells stay
 * exact: each is its own aggregate over its own rows.
 */
export async function getPivot(
  w: WhisperWindow,
  f: Facets,
  rowDim: DimensionKey,
  colDim: DimensionKey,
  m: Measure,
): Promise<PivotResult> {
  const rd = dimMeta(rowDim);
  const cd = dimMeta(colDim);

  // Pick the column axis first, by magnitude, so the cap keeps what matters.
  const colRows = await prisma.$queryRaw<{ key: string }[]>(Prisma.sql`
    SELECT ${Prisma.raw(cd.sql)} AS key
    FROM "WhisperTxn" t
    LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
    ${scoped(w, f, m)}
    GROUP BY 1
    ORDER BY ABS(${Prisma.raw(m.expr!)}) DESC NULLS LAST
    LIMIT ${MAX_COLS + 1}
  `);
  const truncated = colRows.length > MAX_COLS;
  const cols = colRows.slice(0, MAX_COLS).map((c) => c.key);
  const colSet = new Set(cols);

  const cells = await prisma.$queryRaw<{ r: string; c: string; value: string | null }[]>(Prisma.sql`
    SELECT ${Prisma.raw(rd.sql)} AS r,
           ${Prisma.raw(cd.sql)} AS c,
           (${Prisma.raw(m.expr!)})::numeric(24,6)::text AS value
    FROM "WhisperTxn" t
    LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
    ${scoped(w, f, m)}
    GROUP BY 1, 2
  `);

  const axis = truncated ? [...cols, "(other)"] : cols;

  if (!m.additive) {
    // Cells only. Every total on this grid would be a sum of groups, and so would the
    // residual, so each refuses and says why rather than rendering a plausible wrong
    // number. The cells themselves are exact.
    const byRow = new Map<string, Map<string, string>>();
    for (const cell of cells) {
      if (!colSet.has(cell.c)) continue;
      if (!byRow.has(cell.r)) byRow.set(cell.r, new Map());
      if (cell.value !== null) byRow.get(cell.r)!.set(cell.c, cell.value);
    }
    const refusal = cellState(m, null, { subtotal: true });
    const rows = [...byRow.entries()]
      .slice(0, MAX_ROWS)
      .map(([key, row]) => ({ key, cells: axis.map((c) => fmt(m, row.get(c) ?? null)), total: refusal }));
    return {
      kind: "pivot",
      rowDim,
      colDim,
      measure: m,
      cols: axis,
      colsTruncated: truncated,
      rowsTruncated: byRow.size > MAX_ROWS,
      rows,
      colTotals: axis.map(() => refusal),
      grand: refusal,
      sql: sqlOf(w, f, m, [rd.sql, cd.sql]),
    };
  }

  const byRow = new Map<string, Map<string, Money>>();
  for (const cell of cells) {
    // Anything past the cap is folded, never dropped.
    const col = colSet.has(cell.c) ? cell.c : "(other)";
    if (!byRow.has(cell.r)) byRow.set(cell.r, new Map());
    const row = byRow.get(cell.r)!;
    row.set(col, (row.get(col) ?? money(0)).plus(money(cell.value ?? "0")));
  }

  const colTotals = axis.map(() => money(0));
  let grand = money(0);

  const built = [...byRow.entries()]
    .map(([key, row]) => {
      const rowCells = axis.map((c) => row.get(c) ?? money(0));
      const rowTotal = rowCells.reduce((a, v) => a.plus(v), money(0));
      grand = grand.plus(rowTotal);
      return { key, cells: rowCells, rowTotal };
    })
    .sort((a, b) => b.rowTotal.abs().comparedTo(a.rowTotal.abs()));

  const rowsTruncated = built.length > MAX_ROWS;
  const kept = built.slice(0, MAX_ROWS);
  if (rowsTruncated) {
    const rest = built.slice(MAX_ROWS);
    const restCells = axis.map((_, i) => rest.reduce((a, r) => a.plus(r.cells[i]), money(0)));
    kept.push({ key: "(other)", cells: restCells, rowTotal: restCells.reduce((a, v) => a.plus(v), money(0)) });
  }
  for (const r of kept) r.cells.forEach((v, i) => (colTotals[i] = colTotals[i].plus(v)));

  return {
    kind: "pivot",
    rowDim,
    colDim,
    measure: m,
    cols: axis,
    colsTruncated: truncated,
    rowsTruncated,
    rows: kept.map((r) => ({
      key: r.key,
      cells: r.cells.map((v) => fmt(m, v.toString())),
      total: cellState(m, fmt(m, r.rowTotal.toString())),
    })),
    colTotals: colTotals.map((v) => cellState(m, fmt(m, v.toString()))),
    grand: cellState(m, fmt(m, grand.toString())),
    sql: sqlOf(w, f, m, [rd.sql, cd.sql]),
  };
}

// --- series -----------------------------------------------------------------------

/**
 * A measure over time, optionally split by the top values of a dimension.
 *
 * The axis is the window's OWN dense bucket list, not the buckets that carry
 * postings. Building labels from the result set collapses empty days, which
 * compresses the calendar and moves every bar: a 90-day window with 43 active days
 * drew as 43 evenly spaced columns, so a quiet fortnight and a busy one occupied the
 * same width.
 */
export async function getSeries(
  w: WhisperWindow,
  f: Facets,
  m: Measure,
  splitBy: DimensionKey | null,
): Promise<SeriesResult> {
  const bucket = w.grain;
  const b = BUCKET_SQL[bucket];

  let keys: string[] = ["All"];
  if (splitBy) {
    const top = await prisma.$queryRaw<{ key: string }[]>(Prisma.sql`
      SELECT ${Prisma.raw(dimMeta(splitBy).sql)} AS key
      FROM "WhisperTxn" t
      LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
      ${scoped(w, f, m)}
      GROUP BY 1
      ORDER BY ABS(${Prisma.raw(m.expr!)}) DESC NULLS LAST
      LIMIT ${MAX_LINES}
    `);
    keys = top.map((t) => t.key);
  }

  const rows = await prisma.$queryRaw<{ b: string; key: string; value: string | null }[]>(Prisma.sql`
    SELECT ${Prisma.raw(b)} AS b,
           ${splitBy ? Prisma.raw(dimMeta(splitBy).sql) : Prisma.sql`'All'`} AS key,
           (${Prisma.raw(m.expr!)})::numeric(24,6)::text AS value
    FROM "WhisperTxn" t
    LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
    ${scoped(w, f, m)}
    GROUP BY 1, 2
    ORDER BY 1
  `);

  const labels = w.days;
  const index = new Map(labels.map((l, i) => [l, i]));
  const keySet = new Set(keys);

  const lines = keys.map((key) => ({ key, values: labels.map(() => null as number | null), sum: money(0), n: 0 }));
  const lineOf = new Map(lines.map((l) => [l.key, l]));

  for (const r of rows) {
    // Split values outside the top N are dropped rather than folded: a residual LINE
    // is not readable as a residual the way a residual COLUMN is, and the rank form
    // beside it already carries the footing tail.
    if (!keySet.has(r.key)) continue;
    const line = lineOf.get(r.key)!;
    const i = index.get(r.b);
    if (i === undefined || r.value === null) continue;
    line.values[i] = Number(r.value);
    line.sum = line.sum.plus(money(r.value));
    line.n++;
  }

  // A line total sums buckets, so a non-additive measure refuses it. The bars stay
  // exact: each bucket is its own aggregate.
  const totalOf = (l: { sum: Money }) =>
    m.additive ? cellState(m, fmt(m, l.sum.toString())) : cellState(m, null, { subtotal: true });

  return {
    kind: "series",
    measure: m,
    bucket,
    splitBy,
    labels,
    lines: lines.map((l) => ({ key: l.key, values: l.values, total: totalOf(l) })),
    sql: sqlOf(w, f, m, splitBy ? [b, dimMeta(splitBy).sql] : [b], { order: "key" }),
  };
}

// --- facet rail --------------------------------------------------------------------

/** The handful of values on each dimension that carry the cut, so a filter is a click
 *  rather than a guess at a spelling. */
export interface Facet {
  key: DimensionKey;
  label: string;
  param: string;
  /** `key` is the filter VALUE; `name` is what the reader sees. They differ on
   *  account, where the journal filters by numeric id and the rail shows the label. */
  values: { key: string; name: string; gross: string; postings: number }[];
}

const FACET_DIMS: { key: DimensionKey; param: string }[] = [
  { key: "class", param: "cls" },
  { key: "tradeKind", param: "tradeKind" },
  { key: "account", param: "account" },
  { key: "counterparty", param: "counterparty" },
  { key: "item", param: "item" },
];

/** Always gross, never the selected measure: the rail says how much of the cut each
 *  value carries, and a measure that cancels would rank a busy value below a quiet
 *  one. */
export async function getFacets(w: WhisperWindow, f: Facets, m: Measure): Promise<Facet[]> {
  return Promise.all(
    FACET_DIMS.map(async ({ key, param }) => {
      const isAccount = key === "account";
      const keySql = isAccount ? `t."accountId"::text` : dimMeta(key).sql;
      const nameSql = isAccount ? `MIN(COALESCE(a."label", t."accountId"::text))` : `MIN(${keySql})`;
      const rows = await prisma.$queryRaw<{ key: string; name: string; gross: string; postings: number }[]>(Prisma.sql`
        SELECT ${Prisma.raw(keySql)} AS key,
               ${Prisma.raw(nameSql)} AS name,
               SUM(ABS(t."amount"))::numeric(18,2)::text AS gross,
               COUNT(*)::int AS postings
        FROM "WhisperTxn" t
        LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
        ${scoped(w, f, m)}
        GROUP BY 1
        ORDER BY 3 DESC NULLS LAST
        LIMIT 8
      `);
      return {
        key,
        label: dimMeta(key).label,
        param,
        values: rows.map((r) => ({
          key: r.key,
          name: r.name,
          gross: S(money(r.gross ?? "0")),
          postings: r.postings,
        })),
      };
    }),
  );
}
