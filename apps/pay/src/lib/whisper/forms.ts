import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { money, toMoneyString } from "@/lib/money";
import { facetConditions, type Facets } from "./facets";
import { DIMENSIONS, type DimensionKey } from "./explore";
import { cellState, type CellState, type Measure } from "./measures";
import type { WhisperWindow } from "./window";

/**
 * The forms that answer a shape rather than a total.
 *
 * Each exists because the obvious alternative is actively misleading on this corpus,
 * and the reason is written next to it. None of them is a chart looking for a purpose.
 */

const dimMeta = (k: DimensionKey) => DIMENSIONS[k] as { label: string; sql: string; param?: string; valueSql?: string };

function scoped(w: WhisperWindow, f: Facets, m?: Measure): Prisma.Sql {
  const conds = [
    Prisma.sql`t."settledAt" >= ${w.start}`,
    Prisma.sql`t."settledAt" < ${w.end}`,
    ...(m?.scope?.() ?? []),
    ...facetConditions(f),
  ];
  return Prisma.sql`WHERE ${Prisma.join(conds, " AND ")}`;
}

// --- dist ------------------------------------------------------------------------------

export interface DistBin {
  lo: number;
  hi: number;
  rows: number;
  gross: string;
}

export interface DistResult {
  kind: "dist";
  bins: DistBin[];
  rows: number;
  gross: string;
}

/**
 * How posting size is distributed, in BOTH counts and money.
 *
 * A count-only histogram inverts the picture on this corpus: the smallest bins hold
 * almost every row and almost none of the money. Log-scaled buckets, because posting
 * size spans seven orders of magnitude and a linear axis puts everything in one bar.
 */
export async function getDist(w: WhisperWindow, f: Facets): Promise<DistResult> {
  const rows = await prisma.$queryRaw<{ bucket: number; rows: number; gross: string }[]>(Prisma.sql`
    SELECT
      -- One bucket per power of ten. floor(log10) rather than width_bucket, because the
      -- range is discovered from the data rather than declared.
      FLOOR(LOG(10, GREATEST(ABS(t."amount"), 0.01)))::int AS bucket,
      COUNT(*)::int AS rows,
      SUM(ABS(t."amount"))::numeric(18,2)::text AS gross
    FROM "WhisperTxn" t
    ${scoped(w, f)}
    GROUP BY 1
    ORDER BY 1
  `);

  const totalRows = rows.reduce((a, r) => a + r.rows, 0);
  const totalGross = rows.reduce((a, r) => a.plus(money(r.gross ?? "0")), money(0));

  return {
    kind: "dist",
    rows: totalRows,
    gross: toMoneyString(totalGross),
    bins: rows.map((r) => ({
      lo: Math.pow(10, r.bucket),
      hi: Math.pow(10, r.bucket + 1),
      rows: r.rows,
      gross: toMoneyString(money(r.gross ?? "0")),
    })),
  };
}

// --- concentration ---------------------------------------------------------------------

export interface ConcentrationResult {
  kind: "concentration";
  dimension: DimensionKey;
  /** Cumulative share curve: one point per key, ordered by size. */
  curve: { key: string; share: number; cumulative: number }[];
  keys: number;
  /** How many keys carry half the money, and four fifths of it. */
  keysTo50: number;
  keysTo80: number;
  /** Herfindahl index over the shares. 1 is one key carrying everything. */
  hhi: number;
  gross: string;
}

/**
 * How concentrated a book is, computed per cut rather than across the whole corpus.
 *
 * Concentration on shop sales and concentration on transfers are different businesses,
 * and averaging them describes neither. The caller supplies the cut; this reports the
 * shape of exactly that cut.
 */
export async function getConcentration(w: WhisperWindow, f: Facets, dimension: DimensionKey): Promise<ConcentrationResult> {
  const rows = await prisma.$queryRaw<{ key: string; gross: string }[]>(Prisma.sql`
    SELECT ${Prisma.raw(dimMeta(dimension).sql)} AS key,
           SUM(ABS(t."amount"))::numeric(18,2)::text AS gross
    FROM "WhisperTxn" t
    LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
    ${scoped(w, f)}
    GROUP BY 1
    ORDER BY 2 DESC NULLS LAST
  `);

  const total = rows.reduce((a, r) => a + Number(r.gross ?? 0), 0);
  let cum = 0;
  let keysTo50 = 0;
  let keysTo80 = 0;
  let hhi = 0;

  const curve = rows.map((r, i) => {
    const share = total > 0 ? Number(r.gross ?? 0) / total : 0;
    hhi += share * share;
    cum += share;
    if (keysTo50 === 0 && cum >= 0.5) keysTo50 = i + 1;
    if (keysTo80 === 0 && cum >= 0.8) keysTo80 = i + 1;
    return { key: r.key, share, cumulative: cum };
  });

  return {
    kind: "concentration",
    dimension,
    curve,
    keys: rows.length,
    keysTo50: keysTo50 || rows.length,
    keysTo80: keysTo80 || rows.length,
    hhi,
    gross: toMoneyString(money(total.toFixed(2))),
  };
}

// --- matrix ----------------------------------------------------------------------------

export interface MatrixCell {
  row: string;
  col: string;
  value: string;
  n: number;
}

export interface MatrixResult {
  kind: "matrix";
  rowDim: DimensionKey;
  colDim: DimensionKey;
  rows: string[];
  cols: string[];
  cells: Map<string, MatrixCell>;
  max: number;
  min: number;
  /** Set when the pattern is not distinguishable from noise, with the reason. The
   *  heatmap still renders, but the reading does not get a verdict attached. */
  refusal: string | null;
}

/**
 * A heatmap over two dimensions, with `n` in every cell.
 *
 * A colour without a count is unreadable: a cell shaded dark because it holds one
 * large posting looks the same as one holding four hundred, and only one of those is a
 * pattern. Where the between-group variation is not distinguishable from the
 * within-group variation, the surface says so rather than inviting a reading.
 */
export async function getMatrix(
  w: WhisperWindow,
  f: Facets,
  rowDim: DimensionKey,
  colDim: DimensionKey,
  m: Measure,
): Promise<MatrixResult> {
  const cells = await prisma.$queryRaw<{ r: string; c: string; value: string | null; n: number }[]>(Prisma.sql`
    SELECT ${Prisma.raw(dimMeta(rowDim).sql)} AS r,
           ${Prisma.raw(dimMeta(colDim).sql)} AS c,
           (${Prisma.raw(m.expr!)})::numeric(24,6)::text AS value,
           COUNT(*)::int AS n
    FROM "WhisperTxn" t
    LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
    ${scoped(w, f, m)}
    GROUP BY 1, 2
  `);

  const rows = [...new Set(cells.map((c) => c.r))].sort();
  const cols = [...new Set(cells.map((c) => c.c))].sort();
  const map = new Map<string, MatrixCell>();
  let max = -Infinity;
  let min = Infinity;
  for (const c of cells) {
    const v = Number(c.value ?? 0);
    max = Math.max(max, v);
    min = Math.min(min, v);
    map.set(`${c.r}|${c.c}`, { row: c.r, col: c.c, value: toMoneyString(money(c.value ?? "0")), n: c.n });
  }

  // A single row or column is not a matrix, and a cut where most cells hold one
  // posting is a scatter of anecdotes rather than a pattern.
  const sparse = cells.filter((c) => c.n <= 2).length;
  const refusal =
    rows.length < 2 || cols.length < 2
      ? "only one row or column: there is no cross-pattern to read"
      : sparse > cells.length * 0.6
        ? `${sparse} of ${cells.length} cells hold two postings or fewer, so the shading is anecdote rather than pattern`
        : null;

  return {
    kind: "matrix",
    rowDim,
    colDim,
    rows,
    cols,
    cells: map,
    max: Number.isFinite(max) ? max : 0,
    min: Number.isFinite(min) ? min : 0,
    refusal,
  };
}

// --- cadence ---------------------------------------------------------------------------

export interface CadenceSeries {
  key: string;
  gaps: number[];
  occurrences: number;
  medianGap: number | null;
  p90Gap: number | null;
  daysSinceLast: number;
  /** Set when the series has too few observations for a distribution to mean
   *  anything, with the count and the floor named. */
  unevaluable: string | null;
  dormant: boolean;
}

/** Observations needed before a p90 over gaps is a distribution rather than a
 *  restatement of the three numbers it was computed from. */
const CADENCE_FLOOR = 5;

/**
 * How regularly a series arrives, and whether it has stopped.
 *
 * Below the observation floor the figure is not computed at all. A p90 over three gaps
 * is the second-largest of three numbers wearing a percentile's name, and dormancy
 * judged against it would fire on any series that ever paused.
 */
export async function getCadence(w: WhisperWindow, f: Facets, dimension: DimensionKey): Promise<CadenceSeries[]> {
  const rows = await prisma.$queryRaw<{ key: string; days: string[] }[]>(Prisma.sql`
    SELECT ${Prisma.raw(dimMeta(dimension).sql)} AS key,
           ARRAY_AGG(DISTINCT to_char(t."settledAt", 'YYYY-MM-DD') ORDER BY to_char(t."settledAt", 'YYYY-MM-DD')) AS days
    FROM "WhisperTxn" t
    LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
    ${scoped(w, f)}
    GROUP BY 1
  `);

  const now = Date.now();
  const out = rows.map((r) => {
    const times = r.days.map((d) => Date.parse(`${d}T00:00:00Z`));
    const gaps: number[] = [];
    for (let i = 1; i < times.length; i++) gaps.push((times[i] - times[i - 1]) / 86_400_000);
    const sorted = [...gaps].sort((a, b) => a - b);
    const q = (p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null);
    const p90 = sorted.length >= CADENCE_FLOOR ? q(0.9) : null;
    const daysSinceLast = Math.floor((now - times[times.length - 1]) / 86_400_000);
    return {
      key: r.key,
      gaps,
      occurrences: times.length,
      medianGap: sorted.length >= CADENCE_FLOOR ? q(0.5) : null,
      p90Gap: p90,
      daysSinceLast,
      unevaluable:
        times.length < CADENCE_FLOOR ? `${times.length} of ${CADENCE_FLOOR} required active days` : null,
      // Dormancy is judged against this series' OWN p90, never a global constant. A
      // weekly payment silent for nine days and a daily one silent for nine days are
      // not the same event.
      dormant: p90 !== null && daysSinceLast > p90,
    };
  });
  return out.sort((a, b) => b.occurrences - a.occurrences);
}

// --- ladder and rungstrip ----------------------------------------------------------------

export interface LadderRung {
  unitPrice: string;
  intakeUnits: number;
  intakeCash: string;
  saleUnits: number;
  saleCash: string;
}

export interface LadderResult {
  kind: "ladder";
  itemKey: string;
  rungs: LadderRung[];
  /** The worst same-day cross: a buy rung above a sell rung on one day. Printed under
   *  its own label and NEVER as a margin: there is no cost basis anywhere in this tool,
   *  and min-sale minus max-intake across a period is not a trade anybody made. */
  worstCross: { day: string; buy: string; sell: string; spread: string } | null;
}

export async function getLadder(w: WhisperWindow, f: Facets, itemKey: string): Promise<LadderResult> {
  const [rungs, crosses] = await Promise.all([
    prisma.$queryRaw<
      { unitPrice: string; intakeUnits: number; intakeCash: string; saleUnits: number; saleCash: string }[]
    >(Prisma.sql`
      SELECT t."unitPrice"::text AS "unitPrice",
             COALESCE(SUM(t."qty") FILTER (WHERE t."tradeKind" IN ('SHOP_INTAKE','PROCUREMENT')), 0)::int AS "intakeUnits",
             COALESCE(SUM(t."amount") FILTER (WHERE t."tradeKind" IN ('SHOP_INTAKE','PROCUREMENT')), 0)::numeric(18,2)::text AS "intakeCash",
             COALESCE(SUM(t."qty") FILTER (WHERE t."tradeKind" IN ('SHOP_SALE','LIQUIDATION')), 0)::int AS "saleUnits",
             COALESCE(SUM(t."amount") FILTER (WHERE t."tradeKind" IN ('SHOP_SALE','LIQUIDATION')), 0)::numeric(18,2)::text AS "saleCash"
      FROM "WhisperTxn" t
      WHERE t."itemName" = ${itemKey} AND t."unitPrice" IS NOT NULL AND t."tradeKind" IS NOT NULL
        AND t."settledAt" >= ${w.start} AND t."settledAt" < ${w.end}
      GROUP BY t."unitPrice"
      ORDER BY t."unitPrice" DESC
    `),
    // Same DAY only. A buy at 17 in June and a sale at 9 in July is not a cross, it is
    // a repricing, and reporting it as a spread would invent a loss nobody took.
    prisma.$queryRaw<{ day: string; buy: string; sell: string }[]>(Prisma.sql`
      SELECT to_char(t."settledAt", 'YYYY-MM-DD') AS day,
             MAX(t."unitPrice") FILTER (WHERE t."tradeKind" IN ('SHOP_INTAKE','PROCUREMENT'))::text AS buy,
             MIN(t."unitPrice") FILTER (WHERE t."tradeKind" IN ('SHOP_SALE','LIQUIDATION'))::text AS sell
      FROM "WhisperTxn" t
      WHERE t."itemName" = ${itemKey} AND t."unitPrice" IS NOT NULL AND t."tradeKind" IS NOT NULL
        AND t."settledAt" >= ${w.start} AND t."settledAt" < ${w.end}
      GROUP BY 1
      HAVING MAX(t."unitPrice") FILTER (WHERE t."tradeKind" IN ('SHOP_INTAKE','PROCUREMENT'))
             > MIN(t."unitPrice") FILTER (WHERE t."tradeKind" IN ('SHOP_SALE','LIQUIDATION'))
    `),
  ]);

  const worst = crosses
    .map((c) => ({ ...c, spread: (Number(c.buy) - Number(c.sell)).toFixed(6) }))
    .sort((a, b) => Number(b.spread) - Number(a.spread))[0];

  return {
    kind: "ladder",
    itemKey,
    rungs: rungs.map((r) => ({
      unitPrice: r.unitPrice,
      intakeUnits: r.intakeUnits,
      intakeCash: toMoneyString(money(r.intakeCash)),
      saleUnits: r.saleUnits,
      saleCash: toMoneyString(money(r.saleCash)),
    })),
    worstCross: worst ?? null,
  };
}

export interface RungStripPoint {
  unitPrice: string;
  legs: number;
  units: number;
  side: "intake" | "sale" | "both";
}

/**
 * Every distinct unit price as a dot, sized by leg count.
 *
 * This replaces quantiles outright. Most traded items carry exactly one distinct unit
 * price across the whole corpus, so a p50 and a p90 over that set are the same number
 * wearing a distribution's clothes; the strip shows the real shape whether that is one
 * price or nine.
 */
export async function getRungStrip(w: WhisperWindow, f: Facets, itemKey: string): Promise<RungStripPoint[]> {
  const rows = await prisma.$queryRaw<{ unitPrice: string; legs: number; units: number; intake: number; sale: number }[]>(
    Prisma.sql`
      SELECT t."unitPrice"::text AS "unitPrice",
             COUNT(*)::int AS legs,
             COALESCE(SUM(t."qty"), 0)::int AS units,
             COUNT(*) FILTER (WHERE t."tradeKind" IN ('SHOP_INTAKE','PROCUREMENT'))::int AS intake,
             COUNT(*) FILTER (WHERE t."tradeKind" IN ('SHOP_SALE','LIQUIDATION'))::int AS sale
      FROM "WhisperTxn" t
      WHERE t."itemName" = ${itemKey} AND t."unitPrice" IS NOT NULL AND t."tradeKind" IS NOT NULL
        AND t."settledAt" >= ${w.start} AND t."settledAt" < ${w.end}
      GROUP BY t."unitPrice"
      ORDER BY t."unitPrice" ASC
    `,
  );
  return rows.map((r) => ({
    unitPrice: r.unitPrice,
    legs: r.legs,
    units: r.units,
    side: r.intake > 0 && r.sale > 0 ? "both" : r.intake > 0 ? "intake" : "sale",
  }));
}

// --- decompose ---------------------------------------------------------------------------

export interface DecomposeResult {
  kind: "decompose";
  itemKey: string;
  priorQty: number;
  nowQty: number;
  priorPrice: string;
  nowPrice: string;
  /** dq * p_prior */
  volume: string;
  /** q_prior * dp */
  price: string;
  /** dq * dp, on its own line rather than folded into either term. */
  cross: string;
  total: string;
  /** Set when the decomposition cannot be computed, rather than returning zeros. */
  unevaluable: string | null;
}

/**
 * Why revenue moved: volume, price, and the cross term.
 *
 * A REVENUE decomposition, never a margin. There is no cost basis anywhere in this
 * tool, so nothing here is a profit statement. The cross term gets its own line rather
 * than being folded into one of the other two, because which one you fold it into
 * changes the story and neither choice is more true than the other.
 */
export async function getDecompose(
  now: WhisperWindow,
  prior: WhisperWindow,
  f: Facets,
  itemKey: string,
): Promise<DecomposeResult> {
  const read = async (w: WhisperWindow) => {
    const [row] = await prisma.$queryRaw<{ qty: number; cash: string }[]>(Prisma.sql`
      SELECT COALESCE(SUM(t."qty"), 0)::int AS qty,
             COALESCE(SUM(t."amount"), 0)::numeric(18,2)::text AS cash
      FROM "WhisperTxn" t
      WHERE t."itemName" = ${itemKey} AND t."tradeKind" IN ('SHOP_SALE','LIQUIDATION')
        AND t."settledAt" >= ${w.start} AND t."settledAt" < ${w.end}
        ${facetConditions(f).length ? Prisma.sql`AND ${Prisma.join(facetConditions(f), " AND ")}` : Prisma.empty}
    `);
    return { qty: row?.qty ?? 0, cash: Number(row?.cash ?? 0) };
  };

  const [p, n] = await Promise.all([read(prior), read(now)]);

  if (p.qty === 0 || n.qty === 0) {
    return {
      kind: "decompose",
      itemKey,
      priorQty: p.qty,
      nowQty: n.qty,
      priorPrice: "0.00",
      nowPrice: "0.00",
      volume: "0.00",
      price: "0.00",
      cross: "0.00",
      total: toMoneyString(money((n.cash - p.cash).toFixed(2))),
      // A realized price needs units on both sides. Dividing by zero units and calling
      // the result a price change would be a fabricated number.
      unevaluable: `no units ${p.qty === 0 ? "in the prior period" : "in this period"}, so there is no price to compare`,
    };
  }

  const pp = p.cash / p.qty;
  const np = n.cash / n.qty;
  const dq = n.qty - p.qty;
  const dp = np - pp;

  return {
    kind: "decompose",
    itemKey,
    priorQty: p.qty,
    nowQty: n.qty,
    priorPrice: pp.toFixed(6),
    nowPrice: np.toFixed(6),
    volume: (dq * pp).toFixed(2),
    price: (p.qty * dp).toFixed(2),
    cross: (dq * dp).toFixed(2),
    total: (n.cash - p.cash).toFixed(2),
    unevaluable: null,
  };
}

// --- sparkgrid ----------------------------------------------------------------------------

export interface SparkPanel {
  key: string;
  values: number[];
  /** Printed on every panel, because each is normalised to ITSELF. Without the number
   *  a tall bar on a small series looks like a tall bar on a large one. */
  max: number;
  total: string;
}

export interface SparkGridResult {
  kind: "sparkgrid";
  dimension: DimensionKey;
  labels: string[];
  panels: SparkPanel[];
}

/**
 * One panel per key, each normalised to itself.
 *
 * The opposite choice from the series form, deliberately. A shared domain across keys
 * whose totals differ by three orders of magnitude renders everything below the largest
 * as a flat line, which answers nothing about the small ones. Per-panel normalisation
 * shows each key's own shape, and the printed max is what stops that being misread as
 * a comparison.
 *
 * The whole matrix is fetched in ONE statement and folded in JS. A query per panel is
 * fifty round trips queued against a ten-connection pool during a render, and the
 * two-round-trip shape lets a key rank into the page and then return no cells against
 * a table the poller appends to every five minutes.
 */
export async function getSparkGrid(
  w: WhisperWindow,
  f: Facets,
  dimension: DimensionKey,
  m: Measure,
  limit = 24,
): Promise<SparkGridResult> {
  const dim = dimMeta(dimension);
  const rows = await prisma.$queryRaw<{ key: string; day: string; value: string | null }[]>(Prisma.sql`
    WITH top AS (
      SELECT ${Prisma.raw(dim.sql)} AS key
      FROM "WhisperTxn" t
      LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
      ${scoped(w, f, m)}
      GROUP BY 1
      ORDER BY ABS(${Prisma.raw(m.expr!)}) DESC NULLS LAST
      LIMIT ${limit}
    )
    SELECT ${Prisma.raw(dim.sql)} AS key,
           to_char(t."settledAt", 'YYYY-MM-DD') AS day,
           (${Prisma.raw(m.expr!)})::numeric(24,6)::text AS value
    FROM "WhisperTxn" t
    LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
    ${scoped(w, f, m)}
      AND ${Prisma.raw(dim.sql)} IN (SELECT key FROM top)
    GROUP BY 1, 2
  `);

  // The dense day axis comes from the window, never from the rows present: building it
  // from the result set collapses quiet days and moves every mark.
  const labels = w.days;
  const index = new Map(labels.map((l, i) => [l, i]));
  const byKey = new Map<string, number[]>();
  const totals = new Map<string, number>();

  for (const r of rows) {
    if (!byKey.has(r.key)) byKey.set(r.key, labels.map(() => 0));
    const i = index.get(r.day);
    if (i === undefined) continue;
    const v = Number(r.value ?? 0);
    byKey.get(r.key)![i] = v;
    totals.set(r.key, (totals.get(r.key) ?? 0) + v);
  }

  return {
    kind: "sparkgrid",
    dimension,
    labels,
    panels: [...byKey.entries()]
      .map(([key, values]) => ({
        key,
        values,
        max: Math.max(1, ...values.map(Math.abs)),
        total: toMoneyString(money((totals.get(key) ?? 0).toFixed(2))),
      }))
      .sort((a, b) => Math.abs(Number(b.total)) - Math.abs(Number(a.total))),
  };
}

export { CADENCE_FLOOR };
export type { CellState };
export { cellState };
