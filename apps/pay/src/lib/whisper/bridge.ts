import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { money, toMoneyString, type Money } from "@/lib/money";
import type { WhisperWindow } from "./window";

/**
 * The cash bridge: opening balance, every movement that happened in the period,
 * closing balance.
 *
 * This is the number the tool was getting most wrong. The Overview "Profit" KPI
 * excludes INTERNAL and CAPITAL by design, so over a trailing 30 days it reported
 * -1,389,961.77 while the two accounts actually moved +103,072.67 of cash. The
 * bridge shows the whole movement and names the parts that are not operating
 * results, instead of dropping them.
 *
 * Buckets PARTITION the corpus: every posting lands in exactly one, so
 * opening + sum(lines) - closing is 0.00 by construction rather than by luck.
 * Verified on prod at write time: 21,699 rows across 9 buckets summing to the
 * corpus total 55,830.48, and a 0.00 residual in all three months held.
 *
 * Bucket order is load bearing. own_pocket and tax_fines both span classes, so
 * they are claimed before any class or tradeKind test:
 *
 *   own_pocket    both legs of one transfer between the owner's own two accounts,
 *                 keyed on the txnId pair and never on class (65 of the pairs are
 *                 CAPITAL, which an INTERNAL-only rule misses entirely). Nets 0.00.
 *   tax_fines     memo predicates. Deliberately catches the 42 "Personal balance
 *                 tax" rows that classify.ts currently marks INTERNAL through the
 *                 registry-label collision, so the bridge is right before Wave 5
 *                 fixes the underlying class.
 *   goods_in/out  the two trade books, split by tradeKind.
 *   group_funding money moved to or from an estate company.
 *   capital       the owner moving their own money in or out of the treasury.
 *
 * DERIVED, not observed: opening and closing are sums over the posting feed, not
 * independent balance observations. The residual is therefore an identity and is
 * NOT a control that can fail. It renders as a figure with no pass state. The
 * genuine two-source tie (feed against the DCAPI balance endpoint) is Wave 2.
 */

const S = (d: Money) => toMoneyString(d);

/** Ordered. `sub` splits a line without changing the partition. */
const LINES: { key: string; label: string; sub?: { key: string; label: string }[] }[] = [
  { key: "goods_in", label: "Goods sold", sub: [
    { key: "SHOP_SALE", label: "At our signs" },
    { key: "LIQUIDATION", label: "Into other players' signs" },
  ] },
  { key: "goods_out", label: "Goods bought", sub: [
    { key: "SHOP_INTAKE", label: "Our signs paying players" },
    { key: "PROCUREMENT", label: "At other players' signs" },
  ] },
  { key: "salary", label: "Salary" },
  { key: "other_in", label: "Other received" },
  { key: "other_out", label: "Other paid" },
  { key: "tax_fines", label: "Tax and fines" },
  { key: "group_funding", label: "Estate company funding" },
  { key: "capital", label: "Owner capital in and out" },
  { key: "own_pocket", label: "Between own accounts" },
];

export interface BridgeLine {
  key: string;
  label: string;
  amount: string;
  rows: number;
  sub: { key: string; label: string; amount: string; rows: number }[];
}

export interface CashBridge {
  opening: string;
  closing: string;
  movement: string;
  /** closing - opening - movement. An identity on this data, so always 0.00. */
  residual: string;
  lines: BridgeLine[];
  /** Operating result as the Overview computes it, shown next to the cash move
   *  so the gap between the two is visible rather than implicit. */
  operating: string;
  nonOperating: string;
}

interface BucketRow {
  bucket: string;
  trade_kind: string | null;
  n: bigint;
  total: string;
}

export async function getCashBridge(w: WhisperWindow): Promise<CashBridge> {
  const [openingRows, closingRows, buckets] = await Promise.all([
    prisma.$queryRaw<{ total: string | null }[]>`
      SELECT SUM(amount)::text AS total FROM "WhisperTxn" WHERE "settledAt" < ${w.start}
    `,
    prisma.$queryRaw<{ total: string | null }[]>`
      SELECT SUM(amount)::text AS total FROM "WhisperTxn" WHERE "settledAt" < ${w.end}
    `,
    // One pass. The pair CTE is global on purpose: both legs of a transfer settle
    // at the same instant, so a pair is always wholly inside or wholly outside
    // the period and never straddles the boundary.
    prisma.$queryRaw<BucketRow[]>`
      WITH pairs AS (
        SELECT "txnId" FROM "WhisperTxn"
        GROUP BY "txnId"
        HAVING COUNT(*) = 2 AND COUNT(DISTINCT "accountId") = 2 AND SUM(amount) = 0
      )
      SELECT
        CASE
          WHEN t."txnId" IN (SELECT "txnId" FROM pairs)       THEN 'own_pocket'
          WHEN t.memo ILIKE '%balance tax%'
            OR t.memo ILIKE '%property tax%'
            OR t.memo LIKE 'Fine:%'                           THEN 'tax_fines'
          WHEN t."tradeKind" IN ('SHOP_SALE','LIQUIDATION')   THEN 'goods_in'
          WHEN t."tradeKind" IN ('SHOP_INTAKE','PROCUREMENT') THEN 'goods_out'
          WHEN t.class = 'SALARY'                             THEN 'salary'
          WHEN t.class = 'INTERNAL'                           THEN 'group_funding'
          WHEN t.class = 'CAPITAL'                            THEN 'capital'
          WHEN t.amount > 0                                   THEN 'other_in'
          ELSE                                                     'other_out'
        END AS bucket,
        t."tradeKind" AS trade_kind,
        COUNT(*) AS n,
        SUM(t.amount)::text AS total
      FROM "WhisperTxn" t
      WHERE t."settledAt" >= ${w.start} AND t."settledAt" < ${w.end}
      GROUP BY 1, 2
    `,
  ]);

  const opening = money(openingRows[0]?.total ?? "0");
  const closing = money(closingRows[0]?.total ?? "0");

  const byBucket = new Map<string, { total: Money; rows: number }>();
  const byKind = new Map<string, { total: Money; rows: number }>();
  for (const r of buckets) {
    const b = byBucket.get(r.bucket) ?? { total: money(0), rows: 0 };
    b.total = b.total.plus(money(r.total));
    b.rows += Number(r.n);
    byBucket.set(r.bucket, b);
    if (r.trade_kind) {
      const k = byKind.get(r.trade_kind) ?? { total: money(0), rows: 0 };
      k.total = k.total.plus(money(r.total));
      k.rows += Number(r.n);
      byKind.set(r.trade_kind, k);
    }
  }

  let movement = money(0);
  const lines: BridgeLine[] = LINES.map((spec) => {
    const b = byBucket.get(spec.key) ?? { total: money(0), rows: 0 };
    movement = movement.plus(b.total);
    return {
      key: spec.key,
      label: spec.label,
      amount: S(b.total),
      rows: b.rows,
      sub: (spec.sub ?? []).map((s) => {
        const k = byKind.get(s.key) ?? { total: money(0), rows: 0 };
        return { key: s.key, label: s.label, amount: S(k.total), rows: k.rows };
      }),
    };
  });

  // Operating is the P&L view (goods, salary, other). Everything else moved cash
  // without being a result: tax is a real cost but sits outside the trading books
  // until Wave 5 gives it a subclass, so it is called out separately.
  const OPERATING = new Set(["goods_in", "goods_out", "salary", "other_in", "other_out"]);
  let operating = money(0);
  let nonOperating = money(0);
  for (const l of lines) {
    if (OPERATING.has(l.key)) operating = operating.plus(money(l.amount));
    else nonOperating = nonOperating.plus(money(l.amount));
  }

  return {
    opening: S(opening),
    closing: S(closing),
    movement: S(movement),
    residual: S(closing.minus(opening).minus(movement)),
    lines,
    operating: S(operating),
    nonOperating: S(nonOperating),
  };
}
