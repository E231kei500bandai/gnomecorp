import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { money, toMoneyString, type Money } from "@/lib/money";
import { facetConditions, type Facets } from "./facets";

/**
 * The measure registry: every dimension membership and every money measure defined
 * exactly once.
 *
 * Before this, the read layer assembled each figure by hand against module-level
 * array literals scattered through a 780-line file, and five different things were
 * called "revenue". The Overview KPI added registry class sums to advertiser
 * billings from a different perspective, and publisher cost was written out twice
 * with a third variant living in ads/reconcile.ts. They agreed only by luck: every
 * payout in prod happens to be SENT, so the three status predicates coincide.
 *
 * A measure carries its own grain, perspective, unit and drill predicate, so a
 * surface can render it, stamp it with the right as-of, and hand the same predicate
 * to the journal without restating any of it. Nothing here changes a number; the
 * port is gated on a byte-identical golden diff (scripts/whisper-golden.ts).
 */

export type Grain = "POSTING" | "TRADE_EVENT" | "ACCOUNT_DAY" | "SITE_DAY" | "AD_DAY";
export type Perspective = "REGISTRY" | "BEACON" | "SITE_STACK" | "SITE_FUNDME";
export type Unit = "MONEY" | "COUNT" | "QTY" | "UNIT_PRICE";

// --- dimension membership --------------------------------------------------------

/**
 * Operating P&L only. INTERNAL (estate settlement) and CAPITAL (the owner moving
 * their own money) are deliberately in neither, so capital never lands in revenue,
 * spend or profit. The cash bridge is where they become visible.
 */
export const REVENUE_CLASSES = ["TRADE_SALE", "SALARY", "TRANSFER_IN"] as const;
export const SPEND_CLASSES = ["TRADE_BUY", "TRANSFER_OUT"] as const;

/** A counterparty on one of these is the estate itself, not a trading partner. */
export const NON_COUNTERPARTY_CLASSES = ["INTERNAL", "CAPITAL"] as const;

/**
 * Subclasses that keep their class but leave the operating result. Selling a plot
 * and collecting a government auction payout are asset disposals, and booking them
 * as revenue overstated it by 359,500.00, which was 30.6 percent of all TRANSFER_IN.
 *
 * TAX and FINE are deliberately NOT here. They cost the estate real money and belong
 * in spend; they get a subclass so they can have their own line, not so they can
 * disappear from the P&L the way the mislabelled ones did.
 */
export const NON_OPERATING_SUBCLASSES = new Set(["DISPOSAL", "GOV_PAYOUT"]);

/**
 * Site ledger claim types, split into money the estate owns and money it merely
 * holds. Statically known across both money apps and changed only by whoever owns
 * the deploy, so a typed const rather than a table.
 *
 * classifyAccountType returns UNMAPPED for anything absent, which the net position
 * surfaces. The previous membership tests silently dropped an unknown type from
 * BOTH subtotals, so a new claim type would have quietly stopped being counted.
 */
export const CUSTODIAL_TYPES = ["USER", "CAMPAIGN", "PUBLICATION", "UNATTRIBUTED"] as const;
export const OWN_TYPES = ["FEE", "OPERATING"] as const;

export type AccountTypeBucket = "OWN" | "CUSTODIAL" | "UNMAPPED";

export function classifyAccountType(type: string): AccountTypeBucket {
  if ((OWN_TYPES as readonly string[]).includes(type)) return "OWN";
  if ((CUSTODIAL_TYPES as readonly string[]).includes(type)) return "CUSTODIAL";
  return "UNMAPPED";
}

/**
 * The two goods books. The ChestShop sign owner is always party B in both memo
 * grammars, so the verb plus the amount sign says which side of whose sign we were
 * on, which is what tradeKind records.
 */
export const DESK_SPEC = [
  { key: "DESK", label: "Our shops", sell: "SHOP_SALE", buy: "SHOP_INTAKE" },
  { key: "OFF_DESK", label: "Other players' shops", sell: "LIQUIDATION", buy: "PROCUREMENT" },
] as const;

/**
 * A payout that left accrued and has not been reversed. FAILED is excluded because
 * refundPublisherPayout credits it back into accrued, where the residual term picks
 * it up; counting both would double it.
 *
 * This is the single definition. ads/reconcile.ts uses IN (QUEUED, NEEDS_RECONCILE)
 * and the publishers page uses = SENT; all three agree today only because every one
 * of the 1,444 prod payouts is SENT.
 */
export const PAYOUT_COMMITTED_SQL = `status <> 'FAILED'`;

// --- measures --------------------------------------------------------------------

export interface WhisperFilter {
  from: Date;
  to: Date; // required; there is no unbounded read
  accountIds?: number[];
  classes?: string[];
  tradeKinds?: string[];
}

export interface Measure {
  id: string; // stable; appears in URLs and CSV headers
  label: string;
  grain: Grain;
  perspective: Perspective; // whose books this figure is stated from
  unit: Unit;
  /**
   * Whether the figure may be added across rows. False forbids a subtotal cell: the
   * renderer blanks it and recomputes at the total row instead. Summing per-day
   * COUNT(DISTINCT counterparty) gives 2,095 against a true distinct of 1,137, a
   * 184.3 percent overstatement, and nothing in the old type stopped it.
   */
  additive: boolean;
  /** Bumped on any definition change. This is what a stored snapshot keys on, so a
   *  restated figure is distinguishable from a moved one. */
  version: number;
  /**
   * Rows required before the figure means anything. A measure whose definition is a
   * distribution renders "unevaluable: 7 of 20 required" rather than a number
   * computed from too little. Null for measures that are meaningful at n = 1.
   */
  minObservations: number | null;
  sources: readonly string[]; // drives the as-of stamp and the drill decision
  /** One sentence saying what the figure IS, shown in the provenance drawer. */
  definition: string;
  /**
   * The rows behind the figure, or null when none exist. A boolean said a figure was
   * openable without saying with what, which is why nothing consumed it. Null is the
   * honest answer for the ad and site rollups: no posting sits behind a cell, so the
   * number renders with no affordance rather than a link to the wrong row set.
   */
  drill: (f: WhisperFilter) => Facets | null;
  asOf: () => Promise<Date | null>;
  value: (f: WhisperFilter) => Promise<Money>;
  /**
   * The aggregate over `WhisperTxn t` that computes this measure per group, when the
   * measure is groupable at posting grain. Its presence is what lets the Explorer
   * rank, cross-tab and chart the measure on any dimension; a measure without it is a
   * headline figure only. Never an unweighted AVG: across 125 TRADE_SALE items an
   * avg-of-avgs unit price is 919.6329 against a qty-weighted 46.1931, a 19.9x gap.
   */
  expr?: string;
  /** Extra WHERE terms that scope the measure, applied wherever `expr` is used. */
  scope?: () => Prisma.Sql[];
}

const jobAsOf = (name: string) => async () =>
  (await prisma.jobRun.findUnique({ where: { name } }))?.lastSuccessAt ?? null;

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** `to` is EXCLUSIVE on a window and INCLUSIVE on a facet, so the conversion has to
 *  step back a day. Passing the exclusive bound straight through silently widened
 *  every drill by 24 hours. */
const dayBefore = (d: Date) => new Date(d.getTime() - 86_400_000).toISOString().slice(0, 10);

/** The time bound of a filter, as facets. Every drill starts from this. */
const windowFacets = (f: WhisperFilter): Facets => ({
  from: dayOf(f.from),
  to: dayBefore(f.to),
  ...(f.accountIds?.length === 1 ? { account: String(f.accountIds[0]) } : {}),
});

async function sumPostings(f: WhisperFilter, classes: readonly string[]): Promise<Money> {
  const agg = await prisma.whisperTxn.aggregate({
    where: {
      settledAt: { gte: f.from, lt: f.to },
      class: { in: [...classes] },
      ...(f.accountIds ? { accountId: { in: f.accountIds } } : {}),
    },
    _sum: { amount: true },
  });
  return money((agg._sum.amount ?? 0).toString());
}

/** Money in on the owner's own treasury accounts, operating only. */
export const REGISTRY_OPERATING_REVENUE: Measure = {
  id: "registry_operating_revenue",
  label: "Revenue",
  grain: "POSTING",
  perspective: "REGISTRY",
  unit: "MONEY",
  additive: true,
  version: 1,
  minObservations: null,
  sources: ["treasury"],
  definition: "Sum of TRADE_SALE, SALARY and TRANSFER_IN postings on the owner's treasury accounts. INTERNAL and CAPITAL are in neither revenue nor spend.",
  drill: (f) => ({ ...windowFacets(f), clsIn: REVENUE_CLASSES.join(",") }),
  asOf: jobAsOf("whisperTreasurySync"),
  value: (f) => sumPostings(f, REVENUE_CLASSES),
  expr: `SUM(t."amount")`,
  scope: () => [Prisma.sql`t."class" IN (${Prisma.join(REVENUE_CLASSES.map((c) => Prisma.sql`${c}`))})`],
};

/** Money out on the owner's own treasury accounts, operating only. Returned as a
 *  positive magnitude, matching how the surfaces render spend. */
export const REGISTRY_OPERATING_SPEND: Measure = {
  id: "registry_operating_spend",
  label: "Spend",
  grain: "POSTING",
  perspective: "REGISTRY",
  unit: "MONEY",
  additive: true,
  version: 1,
  minObservations: null,
  sources: ["treasury"],
  definition: "Sum of TRADE_BUY and TRANSFER_OUT postings, returned as a positive magnitude. INTERNAL and CAPITAL are excluded so the owner moving their own money never reads as spend.",
  drill: (f) => ({ ...windowFacets(f), clsIn: SPEND_CLASSES.join(",") }),
  asOf: jobAsOf("whisperTreasurySync"),
  value: async (f) => (await sumPostings(f, SPEND_CLASSES)).abs(),
  expr: `ABS(SUM(t."amount"))`,
  scope: () => [Prisma.sql`t."class" IN (${Prisma.join(SPEND_CLASSES.map((c) => Prisma.sql`${c}`))})`],
};

/** What advertisers were billed. A different perspective from registry revenue and
 *  never summable with it without saying so. */
export const BEACON_GROSS_BILLINGS: Measure = {
  id: "beacon_gross_billings",
  label: "Ad revenue",
  grain: "AD_DAY",
  perspective: "BEACON",
  unit: "MONEY",
  additive: true,
  version: 1,
  minObservations: null,
  sources: ["ads:adstatday"],
  definition: "Sum of AdStatDay.spend: what advertisers were billed, stated from the Beacon books.",
  // AdStatDay is a rollup; no posting sits behind a cell, so there is nothing to open.
  drill: () => null,
  asOf: async () => new Date(), // written inline per impression
  value: async (f) => {
    const agg = await prisma.adStatDay.aggregate({
      where: { day: { gte: dayOf(f.from), lt: dayOf(f.to) } },
      _sum: { spend: true },
    });
    return money((agg._sum.spend ?? 0).toString());
  },
};

/**
 * What the publishers are owed or have been paid: every committed payout plus
 * whatever is still sitting in accrued.
 *
 * PublisherEarning.accrued alone is NOT the cost. The payout sweep decrements it to
 * zero when it snapshots a payout, so reading accrued reported 0.150 of cost against
 * 587.23 genuinely paid and overstated Beacon net by the entire paid amount.
 */
export const BEACON_PUBLISHER_COST: Measure = {
  id: "beacon_publisher_cost",
  label: "Publisher share",
  grain: "AD_DAY",
  perspective: "BEACON",
  unit: "MONEY",
  additive: true,
  version: 1,
  minObservations: null,
  sources: ["ads:publisherpayout", "ads:publisherearning"],
  definition: "Every committed publisher payout plus whatever is still accrued. Reading accrued alone reported 0.150 of cost against 587.23 genuinely paid.",
  drill: () => null,
  asOf: async () => new Date(),
  value: async (f) => {
    const rows = await publisherCostRows(dayOf(f.from), dayOf(f.to), "day");
    return rows.reduce((a, r) => a.plus(money(r.total)), money(0));
  },
};

/**
 * Publisher cost split by day or by publisher. One query pair, one status predicate,
 * so the Beacon block and the per-publisher table cannot disagree.
 *
 * Payouts bucket by hourKey ("YYYY-MM-DDTHH") and earnings by dayKey; both reduce to
 * the same UTC day.
 */
export async function publisherCostRows(
  startDay: string,
  endDay: string,
  by: "day" | "publisher",
): Promise<{ key: string; total: string }[]> {
  const [paid, residual] =
    by === "day"
      ? await Promise.all([
          prisma.$queryRaw<{ key: string; total: string }[]>`
            SELECT substring("hourKey" from 1 for 10) AS key, SUM(amount)::text AS total
            FROM "PublisherPayout"
            WHERE status <> 'FAILED'
              AND substring("hourKey" from 1 for 10) >= ${startDay}
              AND substring("hourKey" from 1 for 10) <  ${endDay}
            GROUP BY 1`,
          prisma.publisherEarning.groupBy({
            by: ["dayKey"],
            where: { dayKey: { gte: startDay, lt: endDay } },
            _sum: { accrued: true },
          }),
        ])
      : await Promise.all([
          prisma.$queryRaw<{ key: string; total: string }[]>`
            SELECT "publisherId" AS key, SUM(amount)::text AS total
            FROM "PublisherPayout"
            WHERE status <> 'FAILED'
              AND substring("hourKey" from 1 for 10) >= ${startDay}
              AND substring("hourKey" from 1 for 10) <  ${endDay}
            GROUP BY 1`,
          prisma.publisherEarning.groupBy({
            by: ["publisherId"],
            where: { dayKey: { gte: startDay, lt: endDay } },
            _sum: { accrued: true },
          }),
        ]);

  const byKey = new Map<string, Money>();
  for (const r of paid) byKey.set(r.key, (byKey.get(r.key) ?? money(0)).plus(money(r.total)));
  for (const r of residual) {
    const key = "dayKey" in r ? (r.dayKey as string) : (r.publisherId as string);
    byKey.set(key, (byKey.get(key) ?? money(0)).plus(money((r._sum.accrued ?? 0).toString())));
  }
  return [...byKey].map(([key, total]) => ({ key, total: toMoneyString(total) }));
}

// --- posting-grain measures ------------------------------------------------------

/**
 * The measures a row set can group by. Each carries the aggregate that computes it
 * per group, so ranking, cross-tabbing and charting a measure uses the same
 * definition the headline figure uses rather than a parallel one written in a page.
 *
 * The Explorer previously carried its own six-entry map of SQL fragments with no
 * additive flag, no perspective and no drill, which is exactly the duplication this
 * registry exists to remove.
 */
function measureWhere(m: Measure, f: WhisperFilter): Prisma.Sql {
  const and: Prisma.Sql[] = [
    Prisma.sql`t."settledAt" >= ${f.from}`,
    Prisma.sql`t."settledAt" < ${f.to}`,
    ...(m.scope?.() ?? []),
  ];
  if (f.accountIds?.length) and.push(Prisma.sql`t."accountId" IN (${Prisma.join(f.accountIds)})`);
  if (f.classes?.length) and.push(Prisma.sql`t."class" IN (${Prisma.join(f.classes)})`);
  if (f.tradeKinds?.length) and.push(Prisma.sql`t."tradeKind" IN (${Prisma.join(f.tradeKinds)})`);
  return Prisma.sql`WHERE ${Prisma.join(and, " AND ")}`;
}

/**
 * One scalar from a measure's own aggregate, derived from `expr` rather than written
 * twice. This is what stops a headline figure and the table under it being computed
 * by different code and disagreeing.
 */
async function scalarFromExpr(m: Measure, f: WhisperFilter): Promise<Money> {
  const rows = await prisma.$queryRaw<{ v: string | null }[]>(Prisma.sql`
    SELECT (${Prisma.raw(m.expr!)})::numeric(24,6)::text AS v
    FROM "WhisperTxn" t
    LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
    ${measureWhere(m, f)}
  `);
  return money(rows[0]?.v ?? "0");
}

interface PostingSpec {
  id: string;
  label: string;
  definition: string;
  expr: string;
  unit?: Unit;
  additive?: boolean;
  minObservations?: number | null;
  scope?: () => Prisma.Sql[];
  drill?: (f: WhisperFilter) => Facets;
}

function postingMeasure(spec: PostingSpec): Measure {
  const m: Measure = {
    id: spec.id,
    label: spec.label,
    grain: "POSTING",
    perspective: "REGISTRY",
    unit: spec.unit ?? "MONEY",
    additive: spec.additive ?? true,
    version: 1,
    minObservations: spec.minObservations ?? null,
    sources: ["treasury"],
    definition: spec.definition,
    drill: (f) => (spec.drill ? spec.drill(f) : windowFacets(f)),
    asOf: jobAsOf("whisperTreasurySync"),
    value: (f) => scalarFromExpr(m, f),
    expr: spec.expr,
    scope: spec.scope,
  };
  return m;
}

const tradeKindScope = (kind: string) => () => [Prisma.sql`t."tradeKind" = ${kind}`];

export const POSTING_MEASURES: Measure[] = [
  postingMeasure({
    id: "net",
    label: "Net",
    definition:
      "Signed sum of every posting in the cut. Cancels by construction, so it answers what changed rather than how much moved.",
    expr: `SUM(t."amount")`,
  }),
  postingMeasure({
    id: "gross",
    label: "Gross",
    definition: "Sum of absolute posting amounts: how much money moved, regardless of direction.",
    expr: `SUM(ABS(t."amount"))`,
  }),
  postingMeasure({
    id: "inflow",
    label: "In",
    definition: "Sum of positive postings only.",
    expr: `COALESCE(SUM(t."amount") FILTER (WHERE t."amount" > 0), 0)`,
  }),
  postingMeasure({
    id: "outflow",
    label: "Out",
    definition: "Sum of negative postings only, kept signed so it reads as an outflow.",
    expr: `COALESCE(SUM(t."amount") FILTER (WHERE t."amount" < 0), 0)`,
  }),
  postingMeasure({
    id: "postings",
    label: "Postings",
    definition:
      "Row count at posting grain. One economic event can be several postings: 41 percent of trade postings are fragments of a larger fill.",
    expr: `COUNT(*)`,
    unit: "COUNT",
  }),
  postingMeasure({
    id: "units",
    label: "Units",
    definition: "Sum of traded quantity. Null on every non-trade row, which contributes nothing rather than a zero.",
    expr: `COALESCE(SUM(t."qty"), 0)`,
    unit: "QTY",
  }),
  postingMeasure({
    id: "counterparties",
    label: "Counterparties",
    // Non-additive. Per-day distinct counterparty counts add to 2,095 against a true
    // distinct of 1,137, a 184.3 percent overstatement, and nothing in the old type
    // stopped a surface from summing them.
    additive: false,
    definition:
      "Distinct counterparty names in the cut. Not addable across rows: a name trading on twenty days is one counterparty, not twenty.",
    expr: `COUNT(DISTINCT t."counterparty")`,
    unit: "COUNT",
  }),
  postingMeasure({
    id: "items",
    label: "Items",
    additive: false,
    definition: "Distinct item names in the cut. Not addable across rows.",
    expr: `COUNT(DISTINCT t."itemName")`,
    unit: "COUNT",
  }),
  postingMeasure({
    id: "active_days",
    label: "Active days",
    additive: false,
    definition: "Distinct UTC days carrying at least one posting in the cut. Not addable across rows.",
    expr: `COUNT(DISTINCT to_char(t."settledAt", 'YYYY-MM-DD'))`,
    unit: "COUNT",
  }),
  postingMeasure({
    id: "vwap",
    label: "Unit price (weighted)",
    additive: false,
    // The unweighted average is never offered. Across 125 TRADE_SALE items an
    // avg-of-avgs is 919.6329 against a qty-weighted 46.1931, a 19.9x gap, because a
    // single unit of an expensive item counts as much as a stack of a cheap one.
    definition:
      "SUM(unitPrice * qty) / SUM(qty) from base rows. The unweighted average of averages is 19.9x higher on this corpus and is not offered.",
    expr: `CASE WHEN SUM(t."qty") > 0 THEN SUM(t."unitPrice" * t."qty") / SUM(t."qty") END`,
    unit: "UNIT_PRICE",
    minObservations: 1,
    scope: () => [Prisma.sql`t."unitPrice" IS NOT NULL`, Prisma.sql`t."qty" > 0`],
    drill: (f) => ({ ...windowFacets(f), minQty: "1" }),
  }),
  postingMeasure({
    id: "shop_sale_cash",
    label: "Shop sales",
    definition: "Cash from players buying at our signs (tradeKind SHOP_SALE).",
    expr: `SUM(t."amount")`,
    scope: tradeKindScope("SHOP_SALE"),
    drill: (f) => ({ ...windowFacets(f), tradeKind: "SHOP_SALE" }),
  }),
  postingMeasure({
    id: "shop_intake_cash",
    label: "Shop intake",
    definition: "Cash paid out when players sell into our signs (tradeKind SHOP_INTAKE).",
    expr: `SUM(t."amount")`,
    scope: tradeKindScope("SHOP_INTAKE"),
    drill: (f) => ({ ...windowFacets(f), tradeKind: "SHOP_INTAKE" }),
  }),
  postingMeasure({
    id: "liquidation_cash",
    label: "Liquidation",
    definition: "Cash from selling into other players' signs (tradeKind LIQUIDATION).",
    expr: `SUM(t."amount")`,
    scope: tradeKindScope("LIQUIDATION"),
    drill: (f) => ({ ...windowFacets(f), tradeKind: "LIQUIDATION" }),
  }),
  postingMeasure({
    id: "procurement_cash",
    label: "Procurement",
    definition: "Cash spent buying at other players' signs (tradeKind PROCUREMENT).",
    expr: `SUM(t."amount")`,
    scope: tradeKindScope("PROCUREMENT"),
    drill: (f) => ({ ...windowFacets(f), tradeKind: "PROCUREMENT" }),
  }),
  postingMeasure({
    id: "tax_paid",
    label: "Tax",
    // TAX and FINE keep their class and stay in spend. They cost the estate real
    // money; the subclass exists so they can have their own line, not so they can
    // leave the result the way the mislabelled disposals did.
    definition: "Postings carrying the TAX subclass, kept inside spend rather than excluded from it.",
    expr: `SUM(t."amount")`,
    scope: () => [Prisma.sql`t."subclass" = 'TAX'`],
    drill: (f) => ({ ...windowFacets(f), subclass: "TAX" }),
  }),
  postingMeasure({
    id: "fine_paid",
    label: "Fines",
    definition: "Postings carrying the FINE subclass.",
    expr: `SUM(t."amount")`,
    scope: () => [Prisma.sql`t."subclass" = 'FINE'`],
    drill: (f) => ({ ...windowFacets(f), subclass: "FINE" }),
  }),
];

/** Every measure by id, so a surface can name one rather than restating it. */
export const MEASURES: Record<string, Measure> = Object.fromEntries(
  [
    REGISTRY_OPERATING_REVENUE,
    REGISTRY_OPERATING_SPEND,
    BEACON_GROSS_BILLINGS,
    BEACON_PUBLISHER_COST,
    ...POSTING_MEASURES,
  ].map((m) => [m.id, m]),
);

/** The measures a row set can group by: the ones that carry their own aggregate. */
export const GROUPABLE_MEASURES: Measure[] = Object.values(MEASURES).filter((m) => m.expr !== undefined);

export const measureById = (id: string | undefined): Measure | null =>
  id && MEASURES[id]?.expr !== undefined ? MEASURES[id] : null;

// --- enforcement -----------------------------------------------------------------

/**
 * A ratio of two measures, refused at construction when the pair cannot honestly
 * divide.
 *
 * Adding registry operating revenue to Beacon gross billings is the defect that
 * produced the old Overview Revenue KPI: two sets of books summed as if they were
 * one. A ratio across the same boundary is that error wearing a division sign, so it
 * is refused before a renderer ever sees a number.
 */
export type RatioResult = { ok: true; measure: Measure } | { ok: false; reason: string };

export function buildRatio(numerator: Measure, denominator: Measure): RatioResult {
  if (numerator.perspective !== denominator.perspective) {
    return { ok: false, reason: `${numerator.perspective} over ${denominator.perspective}: different books, not a ratio` };
  }
  if (numerator.grain !== denominator.grain) {
    return { ok: false, reason: `${numerator.grain} over ${denominator.grain}: different grains, not a ratio` };
  }
  if (!numerator.additive || !denominator.additive) {
    return { ok: false, reason: "a non-additive measure cannot be a ratio term" };
  }
  if (!numerator.expr || !denominator.expr) {
    return { ok: false, reason: "both terms must be groupable" };
  }
  const m: Measure = {
    id: `${numerator.id}_per_${denominator.id}`,
    label: `${numerator.label} per ${denominator.label.toLowerCase()}`,
    grain: numerator.grain,
    perspective: numerator.perspective,
    unit: "COUNT",
    // A ratio is never addable, whatever its terms were.
    additive: false,
    version: Math.max(numerator.version, denominator.version),
    minObservations: null,
    sources: [...new Set([...numerator.sources, ...denominator.sources])],
    definition: `${numerator.definition} Divided by: ${denominator.definition}`,
    drill: numerator.drill,
    asOf: numerator.asOf,
    value: (f) => scalarFromExpr(m, f),
    expr: `(${numerator.expr}) / NULLIF((${denominator.expr}), 0)`,
    scope: () => [...(numerator.scope?.() ?? []), ...(denominator.scope?.() ?? [])],
  };
  return { ok: true, measure: m };
}

/**
 * What a cell should render. The rules the renderer applies without asking.
 *
 * `subtotal` marks a cell that aggregates other rows. A non-additive measure has no
 * honest value there, so the cell refuses rather than showing the sum of things that
 * must not be summed.
 */
export type CellState =
  | { kind: "value"; value: string }
  | { kind: "refused"; reason: string }
  | { kind: "unevaluable"; reason: string };

export function cellState(
  m: Measure,
  value: string | null,
  opts: { subtotal?: boolean; observations?: number } = {},
): CellState {
  if (opts.subtotal && !m.additive) {
    return { kind: "refused", reason: `${m.label} is not addable across rows` };
  }
  if (m.minObservations !== null && (opts.observations ?? 0) < m.minObservations) {
    return { kind: "unevaluable", reason: `${opts.observations ?? 0} of ${m.minObservations} required observations` };
  }
  if (value === null) return { kind: "unevaluable", reason: "no rows" };
  return { kind: "value", value };
}

/**
 * A grand total over measures that do not share a perspective is not a number.
 * Adding registry operating revenue to Beacon gross billings counts money from two
 * sets of books as one figure.
 */
export function totalState(measures: Measure[]): CellState {
  const perspectives = new Set(measures.map((m) => m.perspective));
  if (perspectives.size > 1) {
    return { kind: "refused", reason: `spans ${[...perspectives].join(" and ")}: different books` };
  }
  return { kind: "value", value: "" };
}

/** The exact read-only SQL behind a measure over a cut, with literals inlined. It
 *  runs nothing; it exists so a figure can be checked in psql without guessing. */
export function measureSql(m: Measure, f: WhisperFilter, groupBy?: string): string {
  if (!m.expr) return `-- ${m.id} has no posting-grain aggregate`;
  const sql = Prisma.sql`
SELECT ${groupBy ? Prisma.raw(`${groupBy} AS key,`) : Prisma.empty}
       (${Prisma.raw(m.expr)}) AS ${Prisma.raw(`"${m.id}"`)}
FROM "WhisperTxn" t
LEFT JOIN "WhisperAccount" a ON a."accountId" = t."accountId"
${measureWhere(m, f)}${groupBy ? Prisma.raw("\nGROUP BY 1\nORDER BY 2 DESC NULLS LAST") : Prisma.empty}`;
  return inlineLiterals(sql);
}

/** Prisma hands back a parameterised statement; this substitutes the values so the
 *  text is runnable as-is. A parameter list beside a query is not a query. */
export function inlineLiterals(sql: Prisma.Sql): string {
  let i = 0;
  return sql.strings.reduce((acc, part) => {
    if (i >= sql.values.length) return acc + part;
    return acc + part + literal(sql.values[i++]);
  }, "");
}

function literal(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (v instanceof Date) return `'${v.toISOString()}'`;
  if (typeof v === "number" || typeof v === "bigint") return String(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return `'${String(v).replace(/'/g, "''")}'`;
}
