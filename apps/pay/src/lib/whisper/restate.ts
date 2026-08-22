import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { money, toMoneyString } from "@/lib/money";
import { CLASS_VERSION, type ClassifiedTxn } from "./classify";
import type { ReclassTransition } from "./classify-job";

/**
 * Restatement: which rows changed verdict, when, and to what.
 *
 * Between two commits in July, operating revenue moved by 8,376,142.17 and operating
 * spend by 5,304,386.13, and nothing in the database could say which rows moved. The
 * classifier rewrites class, subclass and ruleKey in place, and the only record was a
 * JobRun result field that the next no-op run overwrote. A restatement was therefore
 * observable exactly once, and only if somebody happened to look before the next tick.
 *
 * A per-row event log captures all of it to the cent, and costs one insert per changed
 * row on a job that already rewrites those rows.
 */

/**
 * The measure-definition version, kept beside the classifier's.
 *
 * Without both, the next restatement cannot be split between "the rule changed" and
 * "the measure changed", and those are different problems with different fixes.
 */
export const MEASURE_VERSION = 1;

export interface ClassEventInput {
  accountId: number;
  postingId: bigint;
  fromClass: string | null;
  toClass: string;
  fromSubclass: string | null;
  toSubclass: string | null;
  fromRuleKey: string | null;
  toRuleKey: string | null;
  fromTradeKind: string | null;
  toTradeKind: string | null;
  amount: string;
}

/**
 * Apply an owner override on top of the ruleset.
 *
 * Deliberately after the rules, never instead of them, so the ruleset keeps running
 * and the override register can show which decisions the rules have since caught up
 * with. `supersededClass` records what the rules said at the moment the override was
 * made, which is the only way to tell a still-needed override from a redundant one.
 */
export function applyOverride(
  ruled: ClassifiedTxn,
  override: { class: string | null; subclass: string | null; entityKey: string | null } | undefined,
): ClassifiedTxn {
  if (!override) return ruled;
  return {
    ...ruled,
    class: (override.class ?? ruled.class) as ClassifiedTxn["class"],
    subclass: (override.subclass ?? ruled.subclass) as ClassifiedTxn["subclass"],
    // A ruleKey that still named the rule would make an overridden row look
    // rule-derived, and the override register would be the only place the truth lived.
    ruleKey: "override",
  };
}

/**
 * Write the version record and the event log for one applied pass.
 *
 * The events are keyed on (accountId, postingId, toVersion), so a replay that runs
 * twice at the same version records the change once. That is what makes the log a
 * history rather than a tally of how often the job ran.
 */
export async function recordClassVersion(input: {
  scanned: number;
  changed: number;
  transitions: ReclassTransition[];
  events: ClassEventInput[];
}): Promise<{ version: number; events: number }> {
  const at = new Date();
  const prior = await prisma.whisperClassVersion.findFirst({ orderBy: { version: "desc" } });
  const fromVersion = prior?.version ?? 0;

  await prisma.whisperClassVersion.upsert({
    where: { version: CLASS_VERSION },
    create: {
      version: CLASS_VERSION,
      appliedAt: at,
      // railway up uploads a working tree rather than a git ref, so nothing else in the
      // running process knows which commit it is. The deploy script stamps this before
      // the upload; a null here means the build predates that and says so.
      gitSha: process.env.RAILWAY_GIT_COMMIT_SHA ?? null,
      buildId: process.env.NEXT_PUBLIC_BUILD_ID ?? null,
      rowsScanned: input.scanned,
      rowsChanged: input.changed,
      transitions: input.transitions as unknown as object,
    },
    update: {
      rowsScanned: { increment: input.scanned },
      rowsChanged: { increment: input.changed },
      transitions: input.transitions as unknown as object,
    },
  });

  // createMany with skipDuplicates, so a second pass at the same version adds nothing.
  const created = await prisma.whisperClassEvent.createMany({
    data: input.events.map((e) => ({
      accountId: e.accountId,
      postingId: e.postingId,
      at,
      fromVersion,
      toVersion: CLASS_VERSION,
      fromClass: e.fromClass,
      toClass: e.toClass,
      fromSubclass: e.fromSubclass,
      toSubclass: e.toSubclass,
      fromRuleKey: e.fromRuleKey,
      toRuleKey: e.toRuleKey,
      fromTradeKind: e.fromTradeKind,
      toTradeKind: e.toTradeKind,
      amount: e.amount,
      source: "OBSERVED",
    })),
    skipDuplicates: true,
  });

  return { version: CLASS_VERSION, events: created.count };
}

// --- reads ---------------------------------------------------------------------------

export interface VersionRow {
  version: number;
  appliedAt: Date;
  gitSha: string | null;
  buildId: string | null;
  rowsScanned: number;
  rowsChanged: number;
  transitions: ReclassTransition[];
  /** Signed money that moved between classes at this version. */
  moved: string;
  events: number;
}

export async function getClassVersions(): Promise<VersionRow[]> {
  const [versions, byVersion] = await Promise.all([
    prisma.whisperClassVersion.findMany({ orderBy: { version: "desc" } }),
    prisma.whisperClassEvent.groupBy({ by: ["toVersion"], _count: { _all: true }, _sum: { amount: true } }),
  ]);
  const stats = new Map(byVersion.map((v) => [v.toVersion, v]));
  return versions.map((v) => ({
    version: v.version,
    appliedAt: v.appliedAt,
    gitSha: v.gitSha,
    buildId: v.buildId,
    rowsScanned: v.rowsScanned,
    rowsChanged: v.rowsChanged,
    transitions: (v.transitions ?? []) as unknown as ReclassTransition[],
    moved: toMoneyString(money((stats.get(v.version)?._sum.amount ?? 0).toString())),
    events: stats.get(v.version)?._count._all ?? 0,
  }));
}

export interface ClassEventRow {
  id: string;
  accountId: number;
  postingId: string;
  at: Date;
  fromVersion: number;
  toVersion: number;
  from: string;
  to: string;
  amount: string;
  source: string;
}

export async function getClassEvents(limit = 200): Promise<ClassEventRow[]> {
  const rows = await prisma.whisperClassEvent.findMany({ orderBy: [{ at: "desc" }, { postingId: "desc" }], take: limit });
  const label = (cls: string | null, sub: string | null, rule: string | null) =>
    [cls ?? "(new)", sub, rule && rule !== "override" ? null : rule].filter(Boolean).join(" / ");
  return rows.map((e) => ({
    id: e.id,
    accountId: e.accountId,
    postingId: e.postingId.toString(),
    at: e.at,
    fromVersion: e.fromVersion,
    toVersion: e.toVersion,
    from: label(e.fromClass, e.fromSubclass, e.fromRuleKey),
    to: label(e.toClass, e.toSubclass, e.toRuleKey),
    amount: toMoneyString(money(e.amount.toString())),
    source: e.source,
  }));
}

/**
 * Rows the ruleset produced but nothing recognises: a ruleKey that suddenly carries a
 * large share of the corpus, or a pluginSystem never seen before.
 *
 * Case-normalised EXACT equality, never substring: prod carries `business` at 3 rows
 * and `BusinessPlugin` at 402 as separate real systems, and a substring test would
 * merge them.
 */
export async function getRuleResiduals(): Promise<{
  rules: { ruleKey: string; rows: number; gross: string }[];
  plugins: { pluginSystem: string; rows: number; firstSeen: Date }[];
}> {
  const [rules, plugins] = await Promise.all([
    prisma.$queryRaw<{ ruleKey: string; rows: number; gross: string }[]>`
      SELECT COALESCE("ruleKey", '(none)') AS "ruleKey",
             COUNT(*)::int AS rows,
             SUM(ABS("amount"))::numeric(18,2)::text AS gross
      FROM "WhisperTxn" GROUP BY 1 ORDER BY 3 DESC NULLS LAST
    `,
    prisma.$queryRaw<{ pluginSystem: string; rows: number; firstSeen: Date }[]>`
      SELECT lower(COALESCE("pluginSystem", '(none)')) AS "pluginSystem",
             COUNT(*)::int AS rows,
             MIN("settledAt") AS "firstSeen"
      FROM "WhisperTxn" GROUP BY 1 ORDER BY 3 DESC
    `,
  ]);
  return { rules, plugins };
}

export interface OverrideRow {
  accountId: number;
  postingId: string;
  class: string | null;
  subclass: string | null;
  reason: string;
  supersededClass: string | null;
  supersededRuleKey: string | null;
  createdAt: Date;
  /** True when the ruleset now produces what the override forces, so the override is
   *  doing nothing and can be retired. */
  redundant: boolean;
}

export async function getOverrides(): Promise<OverrideRow[]> {
  const overrides = await prisma.whisperTxnOverride.findMany({ orderBy: { createdAt: "desc" } });
  if (overrides.length === 0) return [];

  // What the row currently carries. An override whose forced class equals what the
  // rules would say anyway is redundant, and saying so is what stops the register
  // accumulating decisions nobody can retire.
  const rows = await prisma.whisperTxn.findMany({
    where: { postingId: { in: overrides.map((o) => o.postingId) } },
    select: { accountId: true, postingId: true, class: true, subclass: true, ruleKey: true },
  });
  const byKey = new Map(rows.map((r) => [`${r.accountId}:${r.postingId}`, r]));

  return overrides.map((o) => {
    const cur = byKey.get(`${o.accountId}:${o.postingId}`);
    return {
      accountId: o.accountId,
      postingId: o.postingId.toString(),
      class: o.class,
      subclass: o.subclass,
      reason: o.reason,
      supersededClass: o.supersededClass,
      supersededRuleKey: o.supersededRuleKey,
      createdAt: o.createdAt,
      // Redundant only when the rules would land on the same verdict WITHOUT the
      // override. The stored ruleKey is "override" on an applied row, so the
      // comparison is against what the rules said when the override was made.
      redundant: cur !== undefined && o.supersededClass !== null && o.supersededClass === o.class,
    };
  });
}

// --- snapshots -------------------------------------------------------------------------

/**
 * What a period looked like at a given pair of versions.
 *
 * Keyed on VERSION rather than on a calendar date. A definition change is invisible to
 * any date-keyed snapshot: June's number moving is not a June event, so a nightly
 * snapshot of June would record the same figure every night and then silently record a
 * different one the night after a rule shipped, with nothing saying why.
 */
export async function whisperSnapshot(): Promise<{ periods: number; written: number }> {
  const { MEASURES } = await import("./measures");
  const { availableMonths, getInception, resolveWindow } = await import("./window");
  const [inception, months] = await Promise.all([getInception(), availableMonths()]);
  if (!inception) return { periods: 0, written: 0 };

  // Closed months only. A snapshot of a period still moving records a figure that was
  // never final, which is the opposite of what a snapshot is for.
  const thisMonth = new Date().toISOString().slice(0, 7);
  const closed = months.filter((m) => m < thisMonth);

  let written = 0;
  for (const periodKey of closed) {
    const w = resolveWindow(periodKey, inception);
    for (const m of Object.values(MEASURES)) {
      if (!m.expr) continue; // headline-only measures have no per-period read here
      const value = await m.value({ from: w.start, to: w.end });
      const res = await prisma.whisperMeasureSnapshot.upsert({
        where: {
          periodKey_measureId_measureVersion_classVersion_facetHash: {
            periodKey,
            measureId: m.id,
            measureVersion: m.version,
            classVersion: CLASS_VERSION,
            // No facets: this is the unfiltered period figure. A hash rather than an
            // empty string so a future filtered snapshot cannot collide with it.
            facetHash: "none",
          },
        },
        create: {
          periodKey,
          measureId: m.id,
          measureVersion: m.version,
          classVersion: CLASS_VERSION,
          facetHash: "none",
          value: value.toString(),
        },
        // A snapshot is written ONCE per version pair. Updating it would destroy the
        // thing it exists to preserve.
        update: {},
      });
      if (res) written++;
    }
  }
  return { periods: closed.length, written };
}

export interface SnapshotDrift {
  periodKey: string;
  measureId: string;
  label: string;
  /** The figure as of the earliest version pair we hold. */
  first: string;
  firstVersions: string;
  latest: string;
  latestVersions: string;
  delta: string;
}

/** Where a closed period's figure has moved since it was closed, and between which
 *  versions. This is the restatement, stated. */
export async function getSnapshotDrift(): Promise<SnapshotDrift[]> {
  const { MEASURES } = await import("./measures");
  const rows = await prisma.whisperMeasureSnapshot.findMany({
    orderBy: [{ periodKey: "asc" }, { measureId: "asc" }, { classVersion: "asc" }, { measureVersion: "asc" }],
  });
  const byKey = new Map<string, typeof rows>();
  for (const r of rows) {
    const k = `${r.periodKey}|${r.measureId}`;
    byKey.set(k, [...(byKey.get(k) ?? []), r]);
  }
  const out: SnapshotDrift[] = [];
  for (const [k, group] of byKey) {
    if (group.length < 2) continue;
    const first = group[0];
    const latest = group[group.length - 1];
    const delta = money(latest.value.toString()).minus(money(first.value.toString()));
    if (delta.isZero()) continue;
    const [periodKey, measureId] = k.split("|");
    out.push({
      periodKey,
      measureId,
      label: MEASURES[measureId]?.label ?? measureId,
      first: toMoneyString(money(first.value.toString())),
      firstVersions: `class ${first.classVersion} / measure ${first.measureVersion}`,
      latest: toMoneyString(money(latest.value.toString())),
      latestVersions: `class ${latest.classVersion} / measure ${latest.measureVersion}`,
      delta: toMoneyString(delta),
    });
  }
  return out.sort((a, b) => money(b.delta).abs().comparedTo(money(a.delta).abs()));
}
