import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { env } from "@/lib/env";
import { CLASS_VERSION, classifyTxn, ESTATE_INTERNAL_NAMES } from "./classify";
import { money, toMoneyString, type Money } from "@/lib/money";
import type { TransactionItem } from "@/lib/dcapi/types";
import { applyOverride, recordClassVersion, type ClassEventInput } from "./restate";

/**
 * Replay classification over the mirror.
 *
 * Classification used to be frozen at insert, so changing a rule meant writing a
 * migration that re-implemented the TypeScript predicates in SQL. That drifted: two
 * opening-balance imports from the same day, same plugin, both matching the capital
 * predicate, ended up in different classes because the code and the migration
 * evaluated the rules in opposite orders.
 *
 * Now a rule change is a version bump plus a reviewed diff. The job takes every row
 * below CLASS_VERSION, reclassifies it from its stored raw columns, and writes back
 * in batches. The per-row version is the watermark, so a row arriving mid-replay is
 * simply picked up on the next pass and nothing has to lock.
 *
 * dryRun reports what would change without writing, which is how a rule change gets
 * reviewed before it lands. It is a read-only mode of the same code path, not a
 * second implementation.
 */

const BATCH = 2000;
const MAX_BATCHES_PER_RUN = 12; // bounded so it cannot stall the sequential poller

export interface ReclassTransition {
  from: string;
  to: string;
  fromSub: string | null;
  toSub: string | null;
  rows: number;
  gross: string;
}

export interface ReclassResult {
  scanned: number;
  changed: number;
  transitions: ReclassTransition[];
  remaining: number;
  dryRun: boolean;
  /** Rows whose verdict changed in ANY field, which is a superset of `changed`: a
   *  ruleKey moving without the class moving is still a restatement of why. */
  events: number;
}

interface Row {
  id: string;
  amount: Prisma.Decimal;
  memo: string | null;
  settledAt: Date;
  initiatorUuid: string | null;
  pluginSystem: string | null;
  class: string;
  subclass: string | null;
  postingId: bigint;
  txnId: bigint;
  accountId: number;
  ruleKey: string | null;
  tradeKind: string | null;
}

/** Rebuild the DCAPI shape the pure classifier expects from the stored raw columns.
 *  Those columns are write-once, so this is the same input the row was first seen
 *  with. */
function asItem(r: Row): TransactionItem {
  return {
    postingId: Number(r.postingId),
    txnId: Number(r.txnId),
    amount: r.amount.toString(),
    memo: r.memo,
    message: null,
    settledAt: r.settledAt.toISOString(),
    initiatorUuid: r.initiatorUuid,
    pluginSystem: r.pluginSystem,
  };
}

export async function whisperClassify(opts: { dryRun?: boolean } = {}): Promise<ReclassResult | { skipped: true }> {
  if (!env.whisperEnabled()) return { skipped: true };
  const dryRun = !!opts.dryRun;

  // The same governed list the insert path passes.
  const extraInternal = ESTATE_INTERNAL_NAMES;

  const transitions = new Map<string, ReclassTransition>();
  const gross = new Map<string, Money>();
  const events: ClassEventInput[] = [];
  let scanned = 0;
  let changed = 0;

  for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch++) {
    const rows = await prisma.whisperTxn.findMany({
      where: { classVersion: { lt: CLASS_VERSION } },
      orderBy: { postingId: "asc" },
      take: BATCH,
      select: {
        id: true, amount: true, memo: true, settledAt: true, initiatorUuid: true,
        pluginSystem: true, class: true, subclass: true, postingId: true, txnId: true,
        // Needed to log the change: the fact key, and the two fields a restatement can
        // move without moving the class.
        accountId: true, ruleKey: true, tradeKind: true,
      },
    });
    if (rows.length === 0) break;
    scanned += rows.length;

    // Owner overrides are applied AFTER the ruleset and materialised onto the row, so
    // no read path has to know they exist. Keyed on the fact key, so they survive a
    // rebuild of the mirror.
    const overrides = await prisma.whisperTxnOverride.findMany({
      where: { postingId: { in: rows.map((r) => r.postingId) } },
    });
    const overrideBy = new Map(overrides.map((o) => [`${o.accountId}:${o.postingId}`, o]));

    const updates: { id: string; cls: string; sub: string | null; rule: string; kind: string | null }[] = [];
    for (const r of rows) {
      const ruled = classifyTxn(asItem(r), extraInternal);
      const c = applyOverride(ruled, overrideBy.get(`${r.accountId}:${r.postingId}`));
      updates.push({ id: r.id, cls: c.class, sub: c.subclass, rule: c.ruleKey, kind: c.tradeKind });

      // Every verdict change is logged per row, not just counted. The transition
      // summary says a class moved; the log says WHICH rows and for how much, which is
      // the difference between knowing a restatement happened and being able to explain
      // it to the cent.
      if (
        c.class !== r.class ||
        c.subclass !== r.subclass ||
        c.ruleKey !== r.ruleKey ||
        c.tradeKind !== r.tradeKind
      ) {
        events.push({
          accountId: r.accountId,
          postingId: r.postingId,
          fromClass: r.class,
          toClass: c.class,
          fromSubclass: r.subclass,
          toSubclass: c.subclass,
          fromRuleKey: r.ruleKey,
          toRuleKey: c.ruleKey,
          fromTradeKind: r.tradeKind,
          toTradeKind: c.tradeKind,
          amount: r.amount.toString(),
        });
      }

      if (c.class !== r.class || c.subclass !== r.subclass) {
        changed++;
        const key = `${r.class}:${r.subclass ?? ""}>${c.class}:${c.subclass ?? ""}`;
        const t = transitions.get(key) ?? {
          from: r.class, to: c.class, fromSub: r.subclass, toSub: c.subclass, rows: 0, gross: "0.00",
        };
        t.rows++;
        transitions.set(key, t);
        gross.set(key, (gross.get(key) ?? money(0)).plus(money(r.amount.toString())));
      }
    }

    if (dryRun) break; // one representative batch is enough to review a rule change

    // One statement per batch. A row-at-a-time loop over 22k rows would hold the
    // sequential poller long enough to delay the ad ingest and the money-op reconcile.
    await prisma.$executeRaw(Prisma.sql`
      UPDATE "WhisperTxn" t
      SET "class" = u.cls, "subclass" = u.sub, "ruleKey" = u.rule,
          "tradeKind" = u.kind, "classVersion" = ${CLASS_VERSION}
      FROM (
        SELECT * FROM unnest(
          ${updates.map((u) => u.id)}::text[],
          ${updates.map((u) => u.cls)}::text[],
          ${updates.map((u) => u.sub)}::text[],
          ${updates.map((u) => u.rule)}::text[],
          ${updates.map((u) => u.kind)}::text[]
        ) AS x(id, cls, sub, rule, kind)
      ) u
      WHERE t."id" = u.id
    `);
  }

  const built = [...transitions.entries()]
    .map(([key, t]) => ({ ...t, gross: toMoneyString(gross.get(key) ?? money(0)) }))
    .sort((a, b) => money(b.gross).abs().comparedTo(money(a.gross).abs()));

  // The version record and the event log are written together, and only on a real
  // pass. A dry run reads and reports; it must not leave a trace that looks like an
  // applied restatement.
  if (!dryRun && events.length > 0) {
    await recordClassVersion({ scanned, changed, transitions: built, events });
  }

  const remaining = await prisma.whisperTxn.count({ where: { classVersion: { lt: CLASS_VERSION } } });
  return {
    scanned,
    changed,
    remaining,
    dryRun,
    events: events.length,
    transitions: built,
  };
}
