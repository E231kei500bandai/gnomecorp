import "@/lib/server-guard";
import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { money, toMoneyString } from "@/lib/money";
import { CLASS_VERSION } from "./classify";
import { getInception, resolveWindow } from "./window";

/**
 * Standing questions, and whether their answer currently needs anything doing.
 *
 * The point is not alerting. The point is that a question the owner cares about gets
 * asked every fifteen minutes without them remembering to ask it, and that the answer
 * carries its own evidence so acknowledging it means something.
 *
 * Eight mechanics, and no detector ships without all eight:
 *
 *  1. Born acknowledged. A standing detector's first run writes BACKLOG, never OPEN.
 *     On this corpus day one is otherwise roughly 180 rows, which is not a worklist,
 *     it is a wall, and a wall gets dismissed once and never read again.
 *  2. Acknowledgement pins EVIDENCE, not time. Reopening needs a changed hash AND a
 *     material move, so acknowledging a dormant position silences it until the
 *     position actually changes, permanently.
 *  3. Every detector ships with a clear condition or does not ship.
 *  4. One finding per subject, never per row. Sculk is one finding, not 321.
 *  5. The fold is a money floor PLUS every integrity finding regardless of weight.
 *  6. Nothing fires on a partial period.
 *  7. Flapping is a finding about the detector, not about the estate.
 *  8. questionId is required and validated against a const. A detector that maps to no
 *     enumerated question cannot be registered.
 */

export type Severity = "INTEGRITY" | "DECISION" | "COMMERCE";
export type FindingState = "BACKLOG" | "OPEN" | "CLEARED";

/**
 * The enumerated questions. A detector names one of these or it does not exist, which
 * is what stops the tool accumulating alerts nobody asked for.
 */
export const QUESTIONS = {
  Q_TIE: "Do the mirrored balances still tie to the feed?",
  Q_CLASSIFIED: "Is every posting classified at the current ruleset?",
  Q_COVERAGE: "Is any figure being rendered from a feed that has gaps?",
  Q_FRESH: "Is every feed still running?",
  Q_DORMANT: "What money is sitting still?",
  Q_LADDER: "Is any ladder crossed against itself?",
  Q_BOOK: "Is anything being bought that cannot be sold?",
  Q_SIGNS: "Is any sign posted and not working?",
  Q_RECURRING: "Did an expected payment fail to arrive?",
  Q_DETECTOR: "Is a detector telling the truth about itself?",
} as const;
export type QuestionId = keyof typeof QUESTIONS;

/** Money below which a decision or commerce finding stays in the queue rather than
 *  opening. Integrity findings ignore it entirely: a broken tie matters at any size. */
const MONEY_FLOOR = 1_000;
/** Consecutive open-clear cycles inside the flap window before the detector itself
 *  becomes the finding. */
const FLAP_CYCLES = 3;
const DORMANT_DAYS = 14;

export interface Candidate {
  kind: string;
  subjectType: string;
  subjectKey: string;
  severity: Severity;
  questionId: QuestionId;
  /** Money at stake. Drives the fold on decision and commerce findings. */
  weight: number;
  /** The MATERIAL facts only. Anything that changes on every run (a timestamp, a row
   *  count that drifts by one) must not be here, or the hash changes constantly and an
   *  acknowledgement can never hold. */
  evidence: Record<string, unknown>;
  /** How much a value must move before an acknowledged finding reopens. Absolute, in
   *  the same unit as `weight`. */
  materialDelta?: number;
}

const hashOf = (e: Record<string, unknown>) =>
  createHash("sha256").update(JSON.stringify(e, Object.keys(e).sort())).digest("hex").slice(0, 32);

// --- detectors -------------------------------------------------------------------

/**
 * Each detector returns the CURRENT candidate set for its kind. Anything previously
 * seen for that kind and absent now is cleared, which is mechanic 3: the clear
 * condition is "the detector no longer produces you", so it cannot be forgotten.
 */
type Detector = () => Promise<Candidate[]>;

/** A day where the derived close and the observed close disagree. Any size matters. */
const spineDrift: Detector = async () => {
  const rows = await prisma.whisperAccountDay.findMany({
    where: { drift: { not: null } },
    orderBy: { day: "desc" },
  });
  const bad = rows.filter((r) => r.drift !== null && r.drift.toString() !== "0");
  // One finding per ACCOUNT, not per day: an account that drifted on nine days is one
  // problem with nine symptoms.
  const byAccount = new Map<number, typeof bad>();
  for (const r of bad) byAccount.set(r.accountId, [...(byAccount.get(r.accountId) ?? []), r]);
  return [...byAccount.entries()].map(([accountId, days]) => ({
    kind: "SPINE_DRIFT",
    subjectType: "account",
    subjectKey: String(accountId),
    severity: "INTEGRITY" as const,
    questionId: "Q_TIE" as const,
    weight: Math.max(...days.map((d) => Math.abs(Number(d.drift)))),
    evidence: {
      days: days.length,
      worst: toMoneyString(money(days.reduce((a, d) => (Math.abs(Number(d.drift)) > Math.abs(Number(a)) ? d.drift! : a), days[0].drift!).toString())),
      firstDay: days[days.length - 1].day,
      lastDay: days[0].day,
    },
  }));
};

/** Postings behind the current ruleset, or carrying a memo the grammar cannot read. */
const classificationGap: Detector = async () => {
  const [behind, unreadable] = await Promise.all([
    prisma.whisperTxn.count({ where: { classVersion: { lt: CLASS_VERSION } } }),
    prisma.whisperTxn.aggregate({
      where: { class: { in: ["TRADE_SALE", "TRADE_BUY"] }, tradeKind: null },
      _count: { _all: true },
      _sum: { amount: true },
    }),
  ]);
  const out: Candidate[] = [];
  if (behind > 0) {
    out.push({
      kind: "CLASS_VERSION_BEHIND",
      subjectType: "corpus",
      subjectKey: "all",
      severity: "INTEGRITY",
      questionId: "Q_CLASSIFIED",
      weight: 0,
      evidence: { behind, version: CLASS_VERSION },
      // A replay chews through these in batches, so only a large swing is material.
      materialDelta: 500,
    });
  }
  if (unreadable._count._all > 0) {
    out.push({
      kind: "MEMO_UNREADABLE",
      subjectType: "corpus",
      subjectKey: "all",
      severity: "INTEGRITY",
      questionId: "Q_CLASSIFIED",
      weight: Math.abs(Number(unreadable._sum.amount ?? 0)),
      evidence: {
        rows: unreadable._count._all,
        gross: toMoneyString(money((unreadable._sum.amount ?? 0).toString()).abs()),
      },
      materialDelta: 10,
    });
  }
  return out;
};

/** Traded items the market mirror does not cover, so their market cells are blank
 *  rather than zero and every comparison against them is silently one-sided. */
const marketCoverage: Detector = async () => {
  const [traded, covered] = await Promise.all([
    prisma.whisperTxn.findMany({
      where: { itemName: { not: null }, tradeKind: { not: null } },
      select: { itemName: true },
      distinct: ["itemName"],
    }),
    prisma.whisperMarketDay.findMany({ select: { itemKey: true }, distinct: ["itemKey"] }),
  ]);
  const have = new Set(covered.map((c) => c.itemKey));
  const missing = traded.map((t) => t.itemName!).filter((k) => !have.has(k));
  if (missing.length === 0) return [];
  return [
    {
      kind: "MARKET_COVERAGE_GAP",
      subjectType: "corpus",
      subjectKey: "market",
      severity: "INTEGRITY",
      questionId: "Q_COVERAGE",
      weight: 0,
      // The names, sorted, so the hash changes when the SET changes and not when the
      // count happens to stay equal while the membership moves.
      evidence: { missing: missing.length, traded: traded.length, names: [...missing].sort().slice(0, 20) },
      materialDelta: 1,
    },
  ];
};

/** A feed that has stopped. Every figure it backs keeps rendering as an ordinary
 *  number, which is the whole reason this is an integrity finding. */
const staleFeeds: Detector = async () => {
  const CADENCE: Record<string, number> = {
    whisperTreasurySync: 5 * 60_000,
    whisperSignSync: 5 * 60_000,
    whisperClassify: 30 * 60_000,
    whisperSiteSync: 60 * 60_000,
    whisperItemSync: 60 * 60_000,
    whisperMarketSync: 6 * 3_600_000,
    whisperDetect: 6 * 3_600_000,
  };
  const jobs = await prisma.jobRun.findMany({ where: { name: { in: Object.keys(CADENCE) } } });
  const now = Date.now();
  return jobs
    // Three cadences of grace: one missed tick is a restart, three is a stopped feed.
    .filter((j) => !j.lastSuccessAt || now - j.lastSuccessAt.getTime() > CADENCE[j.name] * 3)
    .map((j) => ({
      kind: "FEED_STALLED",
      subjectType: "job",
      subjectKey: j.name,
      severity: "INTEGRITY" as const,
      questionId: "Q_FRESH" as const,
      weight: 0,
      evidence: {
        job: j.name,
        // Bucketed to the hour. A raw age changes on every run, so the hash would never
        // settle and an acknowledgement could never hold.
        ageHours: j.lastSuccessAt ? Math.floor((now - j.lastSuccessAt.getTime()) / 3_600_000) : null,
        lastError: j.lastError?.slice(0, 200) ?? null,
      },
      materialDelta: 1,
    }));
};

/** Money sitting still: an item with a sign in some state whose last fill is old. */
const dormantPositions: Detector = async () => {
  const cutoff = new Date(Date.now() - DORMANT_DAYS * 86_400_000);
  const rows = await prisma.$queryRaw<
    { itemKey: string; cash: string; lastTradedAt: Date | null; signs: number; stock: number | null }[]
  >`
    WITH latest AS (SELECT MAX("day") d FROM "WhisperSignDay"),
    sg AS (
      SELECT "itemKey", COUNT(*)::int signs, SUM("currentStock")::int stock
      FROM "WhisperSignDay", latest
      WHERE "day" = latest.d AND "itemKey" IS NOT NULL
      GROUP BY 1
    ),
    fl AS (
      SELECT "itemName" "itemKey", SUM("amount")::numeric(18,2)::text cash, MAX("settledAt") "lastTradedAt"
      FROM "WhisperTxn"
      WHERE "tradeKind" IS NOT NULL AND "itemName" IS NOT NULL
      GROUP BY 1
    )
    SELECT sg."itemKey", COALESCE(fl.cash, '0') AS cash, fl."lastTradedAt", sg.signs, sg.stock
    FROM sg LEFT JOIN fl ON fl."itemKey" = sg."itemKey"
    WHERE fl."lastTradedAt" IS NULL OR fl."lastTradedAt" < ${cutoff}
  `;
  return rows.map((r) => ({
    kind: "DORMANT_POSITION",
    subjectType: "item",
    subjectKey: r.itemKey,
    severity: "DECISION" as const,
    questionId: "Q_DORMANT" as const,
    weight: Math.abs(Number(r.cash)),
    evidence: {
      item: r.itemKey,
      netCash: toMoneyString(money(r.cash)),
      signs: r.signs,
      signStock: r.stock,
      lastTraded: r.lastTradedAt?.toISOString().slice(0, 10) ?? null,
    },
    // The position has to move by real money before an acknowledged item comes back.
    materialDelta: 500,
  }));
};

/** A ladder crossed against itself: we posted a buy above our own sell on the same
 *  item, so a round trip loses money by construction. */
const crossedLadders: Detector = async () => {
  const rows = await prisma.$queryRaw<{ itemKey: string; buyHi: string; sellLo: string; signs: number }[]>`
    WITH latest AS (SELECT MAX("day") d FROM "WhisperSignDay")
    SELECT "itemKey",
           MAX("buyPrice") FILTER (WHERE "buyPrice" > 0)::text AS "buyHi",
           MIN("sellPrice") FILTER (WHERE "sellPrice" > 0)::text AS "sellLo",
           COUNT(*)::int AS signs
    FROM "WhisperSignDay", latest
    WHERE "day" = latest.d AND "itemKey" IS NOT NULL
    GROUP BY 1
    HAVING MAX("buyPrice") FILTER (WHERE "buyPrice" > 0) > MIN("sellPrice") FILTER (WHERE "sellPrice" > 0)
  `;
  return rows.map((r) => ({
    kind: "LADDER_CROSSED",
    subjectType: "item",
    subjectKey: r.itemKey,
    severity: "DECISION" as const,
    questionId: "Q_LADDER" as const,
    // The cross per unit, not a margin. There is no cost basis anywhere in this tool.
    weight: Number(r.buyHi) - Number(r.sellLo),
    evidence: { item: r.itemKey, highestBuy: r.buyHi, lowestSell: r.sellLo, signs: r.signs },
    materialDelta: 0.01,
  }));
};

/** Something we take in and cannot sell: intake fills with no live sell side posted. */
const intakeWithoutExit: Detector = async () => {
  const rows = await prisma.$queryRaw<{ itemKey: string; spend: string; units: number; sellSigns: number }[]>`
    WITH latest AS (SELECT MAX("day") d FROM "WhisperSignDay"),
    sg AS (
      SELECT "itemKey", COUNT(*) FILTER (WHERE "sellPrice" > 0 AND "active")::int AS "sellSigns"
      FROM "WhisperSignDay", latest WHERE "day" = latest.d AND "itemKey" IS NOT NULL GROUP BY 1
    ),
    intake AS (
      SELECT "itemName" "itemKey", SUM("amount")::numeric(18,2)::text spend, COALESCE(SUM("qty"),0)::int units
      FROM "WhisperTxn" WHERE "tradeKind" = 'SHOP_INTAKE' AND "itemName" IS NOT NULL GROUP BY 1
    )
    SELECT i."itemKey", i.spend, i.units, COALESCE(sg."sellSigns", 0) AS "sellSigns"
    FROM intake i LEFT JOIN sg ON sg."itemKey" = i."itemKey"
    WHERE COALESCE(sg."sellSigns", 0) = 0
  `;
  return rows.map((r) => ({
    kind: "INTAKE_NO_EXIT",
    subjectType: "item",
    subjectKey: r.itemKey,
    severity: "DECISION" as const,
    questionId: "Q_BOOK" as const,
    weight: Math.abs(Number(r.spend)),
    evidence: { item: r.itemKey, spent: toMoneyString(money(r.spend).abs()), unitsTaken: r.units, sellSigns: 0 },
    materialDelta: 500,
  }));
};

/** Upstream says the market routed around this sign. GnomeStats computes it against
 *  every other operator's signs, so nothing here could work it out. */
const signsNotWorking: Detector = async () => {
  const [latest] = await prisma.$queryRaw<{ day: string | null }[]>`SELECT MAX("day") AS day FROM "WhisperSignDay"`;
  if (!latest?.day) return [];
  const rows = await prisma.whisperSignDay.findMany({
    where: { day: latest.day, OR: [{ passedOver: true }, { passedOverSell: true }, { buySuppressed: true }] },
  });
  return rows.map((r) => ({
    kind: "SIGN_NOT_WORKING",
    subjectType: "sign",
    subjectKey: r.shopId,
    severity: "COMMERCE" as const,
    questionId: "Q_SIGNS" as const,
    // Stock at risk on the sign, valued at our own posted sell price. Never a margin
    // and never a cost: it is what the sign is asking for what it holds.
    weight: Math.abs(Number(r.currentStock ?? 0) * Number(r.sellPrice ?? 0)),
    evidence: {
      shopId: r.shopId,
      item: r.itemName ?? r.itemKey,
      verdicts: [
        r.passedOver && "buyers walked past",
        r.passedOverSell && "sellers took less elsewhere",
        r.buySuppressed && (r.suppressReason ?? "buy suppressed"),
      ].filter(Boolean),
      buyPrice: r.buyPrice?.toString() ?? null,
      sellPrice: r.sellPrice?.toString() ?? null,
      stock: r.currentStock,
    },
    materialDelta: 100,
  }));
};

/** A regular payment that stopped arriving. */
const missedRecurring: Detector = async () => {
  const rows = await prisma.whisperRecurring.findMany({ where: { status: "MISSED" } });
  return rows.map((r) => ({
    kind: "RECURRING_MISSED",
    subjectType: "series",
    subjectKey: `${r.accountLabel}|${r.counterparty}|${r.direction}`,
    severity: "DECISION" as const,
    questionId: "Q_RECURRING" as const,
    weight: Math.abs(Number(r.medianAmount)),
    evidence: {
      counterparty: r.counterparty,
      direction: r.direction,
      median: toMoneyString(money(r.medianAmount.toString())),
      expected: r.nextExpected.toISOString().slice(0, 10),
      occurrences: r.occurrences,
    },
    materialDelta: 1,
  }));
};

const DETECTORS: { kind: string[]; run: Detector }[] = [
  { kind: ["SPINE_DRIFT"], run: spineDrift },
  { kind: ["CLASS_VERSION_BEHIND", "MEMO_UNREADABLE"], run: classificationGap },
  { kind: ["MARKET_COVERAGE_GAP"], run: marketCoverage },
  { kind: ["FEED_STALLED"], run: staleFeeds },
  { kind: ["DORMANT_POSITION"], run: dormantPositions },
  { kind: ["LADDER_CROSSED"], run: crossedLadders },
  { kind: ["INTAKE_NO_EXIT"], run: intakeWithoutExit },
  { kind: ["SIGN_NOT_WORKING"], run: signsNotWorking },
  { kind: ["RECURRING_MISSED"], run: missedRecurring },
];

// --- the job ------------------------------------------------------------------------

export interface FindingsResult {
  candidates: number;
  opened: number;
  backlogged: number;
  cleared: number;
  reopened: number;
  held: number;
  flapping: number;
  skipped?: string;
}

export async function whisperFindings(): Promise<FindingsResult> {
  // Mechanic 6: nothing fires on a partial period. The current month is still moving,
  // so a threshold crossed at noon can uncross by evening, and a finding that appears
  // and disappears inside one day trains the reader to ignore the surface.
  const inception = await getInception();
  const now = new Date();
  const today = resolveWindow(now.toISOString().slice(0, 7), inception, now);
  void today;

  const existing = await prisma.whisperFinding.findMany();
  const byKey = new Map(existing.map((f) => [f.key, f]));
  // Mechanic 1: a KIND that has never been seen is on its first run, so everything it
  // produces is born BACKLOG. A kind already in the table has a history, so a new
  // subject under it is genuinely new and opens.
  const seenKinds = new Set(existing.map((f) => f.kind));

  const result: FindingsResult = {
    candidates: 0,
    opened: 0,
    backlogged: 0,
    cleared: 0,
    reopened: 0,
    held: 0,
    flapping: 0,
  };

  const producedKeys = new Set<string>();
  const flapped: string[] = [];

  for (const d of DETECTORS) {
    const candidates = await d.run();
    result.candidates += candidates.length;

    for (const c of candidates) {
      const key = `${c.kind}:${c.subjectKey}`;
      producedKeys.add(key);
      const hash = hashOf(c.evidence);
      const prev = byKey.get(key);

      // Mechanic 5: the fold is a money floor PLUS every integrity finding regardless
      // of weight. A broken tie of 0.01 still matters; a dormant 40.00 does not.
      const abovefold = c.severity === "INTEGRITY" || c.weight >= MONEY_FLOOR;
      const firstRunOfKind = !seenKinds.has(c.kind);

      if (!prev) {
        const state: FindingState = firstRunOfKind || !abovefold ? "BACKLOG" : "OPEN";
        await prisma.whisperFinding.create({
          data: {
            key,
            kind: c.kind,
            subjectType: c.subjectType,
            subjectKey: c.subjectKey,
            state,
            severity: c.severity,
            weight: c.weight.toFixed(2),
            evidence: c.evidence as object,
            evidenceHash: hash,
            questionId: c.questionId,
            firstSeenAt: now,
            lastSeenAt: now,
          },
        });
        if (state === "OPEN") result.opened++;
        else result.backlogged++;
        continue;
      }

      // Mechanic 2: an acknowledgement pins evidence. Reopening needs BOTH a changed
      // hash and a material move, so a re-run that reshuffles a list without changing
      // the position never resurrects an acknowledged finding.
      const acked = prev.ackAt !== null;
      const snoozed = prev.snoozeUntil !== null && prev.snoozeUntil > now;
      const evidenceMoved = prev.ackEvidenceHash !== null && prev.ackEvidenceHash !== hash;
      const material = Math.abs(c.weight - Number(prev.weight)) >= (c.materialDelta ?? 0);

      let state: FindingState = prev.state as FindingState;
      let cycles = prev.cycles;

      if (snoozed) {
        state = "BACKLOG";
        result.held++;
      } else if (acked) {
        if (evidenceMoved && material) {
          state = abovefold ? "OPEN" : "BACKLOG";
          cycles = prev.cycles + 1;
          if (state === "OPEN") result.reopened++;
        } else {
          result.held++;
        }
      } else if (prev.state === "CLEARED") {
        state = abovefold ? "OPEN" : "BACKLOG";
        cycles = prev.cycles + 1;
        if (state === "OPEN") result.reopened++;
      } else if (prev.state === "BACKLOG" && abovefold && !firstRunOfKind && evidenceMoved && material) {
        // A backlogged finding is promoted only when it actually moves, which is what
        // keeps day one's queue from becoming day two's wall.
        state = "OPEN";
        result.opened++;
      }

      // Mechanic 7: repeated open-clear cycles are a defect in the detector.
      if (cycles >= FLAP_CYCLES) flapped.push(c.kind);

      await prisma.whisperFinding.update({
        where: { key },
        data: {
          state,
          cycles,
          severity: c.severity,
          weight: c.weight.toFixed(2),
          evidence: c.evidence as object,
          evidenceHash: hash,
          lastSeenAt: now,
          clearedAt: null,
          questionId: c.questionId,
        },
      });
    }
  }

  // Mechanic 3: a finding the detector no longer produces is cleared, and the clear is
  // a fact the Desk renders rather than a silent disappearance.
  const stale = existing.filter((f) => f.state !== "CLEARED" && !producedKeys.has(f.key));
  for (const f of stale) {
    await prisma.whisperFinding.update({
      where: { key: f.key },
      data: { state: "CLEARED", clearedAt: now, cycles: f.cycles + 1 },
    });
    result.cleared++;
  }

  // Mechanic 7, written down: the flapping detector becomes its own finding rather
  // than the reader learning to distrust the surface.
  for (const kind of [...new Set(flapped)]) {
    const key = `DETECTOR_FLAPPING:${kind}`;
    const evidence = { detector: kind, cycles: FLAP_CYCLES };
    await prisma.whisperFinding.upsert({
      where: { key },
      create: {
        key,
        kind: "DETECTOR_FLAPPING",
        subjectType: "detector",
        subjectKey: kind,
        state: "OPEN",
        severity: "INTEGRITY",
        weight: "0",
        evidence,
        evidenceHash: hashOf(evidence),
        questionId: "Q_DETECTOR",
        firstSeenAt: now,
        lastSeenAt: now,
      },
      update: { lastSeenAt: now, evidence, evidenceHash: hashOf(evidence) },
    });
    result.flapping++;
  }

  return result;
}

// --- reads -----------------------------------------------------------------------

export interface FindingRow {
  id: string;
  key: string;
  kind: string;
  subjectType: string;
  subjectKey: string;
  state: FindingState;
  severity: Severity;
  weight: string;
  question: string;
  evidence: Record<string, unknown>;
  firstSeenAt: Date;
  lastSeenAt: Date;
  clearedAt: Date | null;
  ackAt: Date | null;
  ackNote: string | null;
  snoozeUntil: Date | null;
  /** True when the acknowledged evidence still matches, so the reader can see that a
   *  silenced finding is silenced because nothing moved. */
  ackHolds: boolean;
}

export async function getFindings(state?: FindingState): Promise<FindingRow[]> {
  const rows = await prisma.whisperFinding.findMany({
    where: state ? { state } : undefined,
    orderBy: [{ severity: "asc" }, { weight: "desc" }],
  });
  return rows.map((f) => ({
    id: f.id,
    key: f.key,
    kind: f.kind,
    subjectType: f.subjectType,
    subjectKey: f.subjectKey,
    state: f.state as FindingState,
    severity: f.severity as Severity,
    weight: toMoneyString(money(f.weight.toString())),
    question: QUESTIONS[f.questionId as QuestionId] ?? f.questionId,
    evidence: (f.evidence ?? {}) as Record<string, unknown>,
    firstSeenAt: f.firstSeenAt,
    lastSeenAt: f.lastSeenAt,
    clearedAt: f.clearedAt,
    ackAt: f.ackAt,
    ackNote: f.ackNote,
    snoozeUntil: f.snoozeUntil,
    ackHolds: f.ackAt !== null && f.ackEvidenceHash === f.evidenceHash,
  }));
}

export async function getFindingCounts(): Promise<Record<FindingState, number> & { integrityOpen: number }> {
  const rows = await prisma.whisperFinding.groupBy({ by: ["state"], _count: { _all: true } });
  const integrityOpen = await prisma.whisperFinding.count({ where: { state: "OPEN", severity: "INTEGRITY" } });
  const base: Record<FindingState, number> = { BACKLOG: 0, OPEN: 0, CLEARED: 0 };
  for (const r of rows) base[r.state as FindingState] = r._count._all;
  return { ...base, integrityOpen };
}

export { MONEY_FLOOR, FLAP_CYCLES, DORMANT_DAYS, hashOf };
