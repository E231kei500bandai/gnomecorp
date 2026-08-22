import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { money, toMoneyString, type Money } from "@/lib/money";
import { facetConditions, type Facets } from "./facets";
import { DIMENSIONS, type DimensionKey } from "./explore";
import { cellState, type CellState, type Measure } from "./measures";
import type { WhisperWindow } from "./window";

/**
 * Why it moved.
 *
 * Every other form states a period. This one states the difference between two, and
 * attributes it: which keys carry the move, which arrived, which left, and which
 * dimension explains the most of it. Answering that by hand meant loading the same
 * page twice and diffing by eye, which is exactly the work a tool should be doing.
 *
 * Attribution only holds because money is additive at posting grain: the per-key
 * contributions sum to the headline delta by construction, not by luck. A measure
 * that is not additive cannot be attributed this way at all, and says so rather than
 * producing a plausible decomposition that does not foot.
 */

const MAX_KEYS = 40;

export type Bucket = "common" | "arrived" | "departed";

export interface DeltaRow {
  key: string;
  now: string;
  prior: string;
  delta: string;
  /** Share of the total absolute movement across keys, so a row's weight is readable
   *  even when the headline delta nearly cancels. */
  share: string | null;
  bucket: Bucket;
  drill: { param: string; value: string } | null;
}

export interface DeltaResult {
  kind: "delta";
  dimension: DimensionKey;
  measure: Measure;
  nowTotal: CellState;
  priorTotal: CellState;
  headline: CellState;
  /** Sum of absolute per-key deltas. Larger than the headline whenever keys offset
   *  each other, which is the difference between a quiet period and a churning one. */
  churn: string;
  rows: DeltaRow[];
  counts: Record<Bucket, number>;
  /** Rows past the cap, folded so the visible rows plus this line foot to the
   *  headline. */
  tail: { keys: number; delta: string } | null;
  /** How concentrated the movement is, computed over EVERY key rather than the
   *  visible page: a cap-length list would make a broad dimension look focused. */
  concentration: { topShare: number; keysTo80: number; keysTo80Capped: boolean };
  /** Set when the measure cannot be attributed, with the reason. */
  refused: string | null;
}

const S = (d: Money) => toMoneyString(d);
const dimMeta = (k: DimensionKey) => DIMENSIONS[k] as { label: string; sql: string; param?: string; valueSql?: string };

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
 * One FULL OUTER JOIN, not two queries diffed in TypeScript.
 *
 * A key present in only one window is the interesting case and the one a pair of
 * inner-joined queries silently drops: a supplier who stopped trading contributes
 * their whole prior figure to the move and would otherwise never appear.
 */
export async function getDelta(
  now: WhisperWindow,
  prior: WhisperWindow,
  f: Facets,
  dimension: DimensionKey,
  m: Measure,
): Promise<DeltaResult> {
  const dim = dimMeta(dimension);

  if (!m.additive) {
    return {
      kind: "delta",
      dimension,
      measure: m,
      nowTotal: cellState(m, null, { subtotal: true }),
      priorTotal: cellState(m, null, { subtotal: true }),
      headline: cellState(m, null, { subtotal: true }),
      churn: "0.00",
      rows: [],
      counts: { common: 0, arrived: 0, departed: 0 },
      tail: null,
      concentration: { topShare: 0, keysTo80: 0, keysTo80Capped: false },
      // A decomposition of a distinct count into per-key contributions does not sum
      // to the change in the distinct count, so it is not offered at all.
      refused: `${m.label} is not addable, so its change cannot be attributed to keys`,
    };
  }

  const rows = await prisma.$queryRaw<
    { key: string; fval: string | null; now: string | null; prior: string | null }[]
  >(Prisma.sql`
    WITH n AS (
      SELECT ${Prisma.raw(dim.sql)} AS key,
             ${dim.valueSql ? Prisma.raw(`MIN(${dim.valueSql})`) : Prisma.sql`NULL`} AS fval,
             (${Prisma.raw(m.expr!)})::numeric(24,6) AS v
      FROM "WhisperTxn" t
      LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
      ${scoped(now, f, m)}
      GROUP BY 1
    ),
    p AS (
      SELECT ${Prisma.raw(dim.sql)} AS key,
             ${dim.valueSql ? Prisma.raw(`MIN(${dim.valueSql})`) : Prisma.sql`NULL`} AS fval,
             (${Prisma.raw(m.expr!)})::numeric(24,6) AS v
      FROM "WhisperTxn" t
      LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
      ${scoped(prior, f, m)}
      GROUP BY 1
    )
    SELECT COALESCE(n.key, p.key) AS key,
           COALESCE(n.fval, p.fval) AS fval,
           n.v::text AS now,
           p.v::text AS prior
    FROM n FULL OUTER JOIN p ON n.key = p.key
    ORDER BY ABS(COALESCE(n.v, 0) - COALESCE(p.v, 0)) DESC
  `);

  const counts: Record<Bucket, number> = { common: 0, arrived: 0, departed: 0 };
  let churn = money(0);
  let nowTotal = money(0);
  let priorTotal = money(0);

  const all = rows.map((r) => {
    const nowV = money(r.now ?? "0");
    const priorV = money(r.prior ?? "0");
    const delta = nowV.minus(priorV);
    const bucket: Bucket = r.now === null ? "departed" : r.prior === null ? "arrived" : "common";
    counts[bucket]++;
    churn = churn.plus(delta.abs());
    nowTotal = nowTotal.plus(nowV);
    priorTotal = priorTotal.plus(priorV);
    return { key: r.key, fval: r.fval, nowV, priorV, delta, bucket };
  });

  const churnStr = S(churn);

  // Concentration over the WHOLE key set. Computing it from the capped page would
  // report a dimension with four hundred evenly moving keys as focused, which is the
  // opposite of what it is.
  const sortedAbs = all.map((r) => Number(r.delta.abs().toString())).sort((a, b) => b - a);
  const churnNum = Number(churn.toString());
  let acc = 0;
  let keysTo80 = sortedAbs.length;
  let reached = churnNum === 0;
  for (let k = 0; k < sortedAbs.length; k++) {
    acc += sortedAbs[k];
    if (churnNum > 0 && acc / churnNum >= 0.8) {
      keysTo80 = k + 1;
      reached = true;
      break;
    }
  }

  const kept = all.slice(0, MAX_KEYS);
  const rest = all.slice(MAX_KEYS);
  const headline = nowTotal.minus(priorTotal);

  return {
    kind: "delta",
    dimension,
    measure: m,
    nowTotal: cellState(m, S(nowTotal)),
    priorTotal: cellState(m, S(priorTotal)),
    headline: cellState(m, S(headline)),
    churn: churnStr,
    counts,
    rows: kept.map((r) => ({
      key: r.key,
      now: S(r.nowV),
      prior: S(r.priorV),
      delta: S(r.delta),
      share: churn.isZero() ? null : pct(r.delta.abs(), churn),
      bucket: r.bucket,
      drill: dim.param && r.fval !== null ? { param: dim.param, value: r.fval } : null,
    })),
    // The tail folds rather than truncating, so the visible rows plus one line still
    // reconcile to the headline.
    tail: rest.length ? { keys: rest.length, delta: S(rest.reduce((a, r) => a.plus(r.delta), money(0))) } : null,
    concentration: {
      topShare: churnNum > 0 ? sortedAbs[0] / churnNum : 0,
      keysTo80,
      keysTo80Capped: !reached,
    },
    refused: null,
  };
}

function pct(part: Money, whole: Money): string {
  const p = Number(part.toString()) / Number(whole.toString());
  if (!Number.isFinite(p)) return "0%";
  const v = p * 100;
  return `${v < 0.1 && v > 0 ? "<0.1" : (Math.round(v * 10) / 10).toString()}%`;
}

// --- explain -----------------------------------------------------------------------

export interface ExplainDimension {
  dimension: DimensionKey;
  label: string;
  keys: number;
  /** Sum of absolute per-key deltas on this dimension. */
  churn: string;
  /** Share of that churn carried by the single largest key. Reported, but NOT the
   *  ranking metric: on a dimension with two keys a 70 percent top share is what
   *  chance produces, and account ranked above counterparty for exactly that reason. */
  topShare: number;
  /** How many keys it takes to cover 80 percent of the churn. */
  keysTo80: number;
  /**
   * keysTo80 as a fraction of the dimension's key count, and the ranking metric.
   *
   * This is what "explains the move" actually means: five names out of 683 carrying
   * 80 percent of the change is a finding, and two accounts out of two carrying it is
   * arithmetic. Lower is more informative.
   */
  focus: number;
  top: { key: string; delta: string; share: string | null }[];
}

export interface ExplainResult {
  kind: "explain";
  measure: Measure;
  headline: CellState;
  nowTotal: CellState;
  priorTotal: CellState;
  dimensions: ExplainDimension[];
  refused: string | null;
}

/**
 * The one form that proposes rather than answers.
 *
 * Runs the single-key attribution across every dimension and ranks them by how
 * concentrated the movement is: a dimension whose largest key carries most of the
 * total absolute change is telling you something, and one whose change is spread
 * evenly across four hundred keys is not.
 *
 * Explicitly NOT a causal claim. It reports where the movement sits, which is a fact,
 * and leaves why to the reader. Every dimension's churn is stated beside its rank so
 * a high concentration over a trivial amount of money is visible as trivial.
 */
const keyCount = (r: DeltaResult) => r.counts.common + r.counts.arrived + r.counts.departed;

export async function getExplain(
  now: WhisperWindow,
  prior: WhisperWindow,
  f: Facets,
  m: Measure,
  dimensions: DimensionKey[],
): Promise<ExplainResult> {
  if (!m.additive) {
    const refusal = cellState(m, null, { subtotal: true });
    return {
      kind: "explain",
      measure: m,
      headline: refusal,
      nowTotal: refusal,
      priorTotal: refusal,
      dimensions: [],
      refused: `${m.label} is not addable, so its change cannot be attributed`,
    };
  }

  const results = await Promise.all(dimensions.map((d) => getDelta(now, prior, f, d, m)));

  const scored = results
    .map((r, i): ExplainDimension => ({
      dimension: dimensions[i],
      label: dimMeta(dimensions[i]).label,
      keys: r.counts.common + r.counts.arrived + r.counts.departed,
      churn: r.churn,
      topShare: r.concentration.topShare,
      keysTo80: r.concentration.keysTo80,
      focus: keyCount(r) > 0 ? r.concentration.keysTo80 / keyCount(r) : 1,
      top: r.rows.slice(0, 3).map((x) => ({ key: x.key, delta: x.delta, share: x.share })),
    }))
    // Most informative first: the smallest fraction of a dimension's keys needed to
    // account for most of its movement. A tie breaks toward the larger movement, so a
    // tightly concentrated but trivial dimension does not outrank a real one.
    .sort((a, b) => a.focus - b.focus || Number(b.churn) - Number(a.churn));

  const first = results[0];
  return {
    kind: "explain",
    measure: m,
    headline: first?.headline ?? cellState(m, "0.00"),
    nowTotal: first?.nowTotal ?? cellState(m, "0.00"),
    priorTotal: first?.priorTotal ?? cellState(m, "0.00"),
    dimensions: scored,
    refused: null,
  };
}

// --- bridge on any dimension --------------------------------------------------------

export interface BridgeLine {
  key: string;
  amount: string;
  share: string | null;
  drill: { param: string; value: string } | null;
}

export interface DimBridgeResult {
  kind: "bridge";
  dimension: DimensionKey;
  measure: Measure;
  opening: string;
  closing: string;
  movement: string;
  lines: BridgeLine[];
  /** Closing minus opening minus the sum of the lines. An algebraic identity: it is
   *  zero or the bucketing is wrong, so it never gets a pass badge. */
  residual: string;
  /** True when the opening and closing come from the balance spine rather than being
   *  assumed zero, so a reader knows whether the walk is anchored. */
  anchored: boolean;
}

/**
 * Opening, movement grouped by any dimension, closing, residual.
 *
 * The existing cash bridge groups by class and only by class. The same walk on
 * counterparty, item or trade kind is the same arithmetic over a different key, and
 * the residual line stays what it always was: an identity, not a plug. If it is
 * non-zero the buckets do not partition the postings, which is a defect rather than a
 * rounding difference.
 */
export async function getDimBridge(
  w: WhisperWindow,
  f: Facets,
  dimension: DimensionKey,
  m: Measure,
): Promise<DimBridgeResult> {
  const dim = dimMeta(dimension);

  const [lines, spine] = await Promise.all([
    prisma.$queryRaw<{ key: string; fval: string | null; v: string | null }[]>(Prisma.sql`
      SELECT ${Prisma.raw(dim.sql)} AS key,
             ${dim.valueSql ? Prisma.raw(`MIN(${dim.valueSql})`) : Prisma.sql`NULL`} AS fval,
             (${Prisma.raw(m.expr!)})::numeric(24,6)::text AS v
      FROM "WhisperTxn" t
      LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
      ${scoped(w, f, m)}
      GROUP BY 1
      ORDER BY ABS(${Prisma.raw(m.expr!)}) DESC NULLS LAST
      LIMIT ${MAX_KEYS}
    `),
    // The spine anchors the walk. Without it the bridge starts at zero, which is only
    // honest for an all-time window.
    prisma.$queryRaw<{ opening: string | null; closing: string | null }[]>(Prisma.sql`
      SELECT
        (SELECT SUM("derivedClose")::text FROM "WhisperAccountDay"
          WHERE "day" = (SELECT MAX("day") FROM "WhisperAccountDay" WHERE "day" < ${w.start.toISOString().slice(0, 10)})) AS opening,
        (SELECT SUM("derivedClose")::text FROM "WhisperAccountDay"
          WHERE "day" = (SELECT MAX("day") FROM "WhisperAccountDay" WHERE "day" < ${w.end.toISOString().slice(0, 10)})) AS closing
    `),
  ]);

  // The movement total is recomputed over the base rows, not summed from the capped
  // line list, so the residual measures the bucketing rather than the cap.
  const [{ v: movementRaw }] = await prisma.$queryRaw<{ v: string | null }[]>(Prisma.sql`
    SELECT (${Prisma.raw(m.expr!)})::numeric(24,6)::text AS v
    FROM "WhisperTxn" t
    LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
    ${scoped(w, f, m)}
  `);

  const movement = money(movementRaw ?? "0");
  const shown = lines.reduce((a, l) => a.plus(money(l.v ?? "0")), money(0));
  const anchored = spine[0]?.opening != null && spine[0]?.closing != null;
  const opening = money(spine[0]?.opening ?? "0");
  const closing = anchored ? money(spine[0]!.closing!) : opening.plus(movement);
  const churn = lines.reduce((a, l) => a.plus(money(l.v ?? "0").abs()), money(0));

  return {
    kind: "bridge",
    dimension,
    measure: m,
    opening: S(opening),
    closing: S(closing),
    movement: S(movement),
    lines: lines.map((l) => ({
      key: l.key,
      amount: S(money(l.v ?? "0")),
      share: churn.isZero() ? null : pct(money(l.v ?? "0").abs(), churn),
      drill: dim.param && l.fval !== null ? { param: dim.param, value: l.fval } : null,
    })),
    residual: S(movement.minus(shown)),
    anchored,
  };
}
