import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { money, toMoneyString } from "@/lib/money";
import { getBalanceHistory } from "./balances";
import { getCounterparties, getNetPosition, getWhisperStatus } from "./queries";
import type { WhisperWindow } from "./window";

/**
 * What needs a decision, ranked.
 *
 * Every signal here was already computed and then thrown away: lastSeen on the
 * counterparty rows, breaks from the feed tie, MISSED on the recurring series,
 * unmappedTypes from the net position, skipped jobs from the sync status. The area
 * knew all of it and made the reader go find it across six tables.
 *
 * Ordered by severity then by money, because a list that needs reading in full is
 * the thing this replaces.
 */

export type Severity = "critical" | "warn" | "info";

export interface Signal {
  key: string;
  severity: Severity;
  title: string;
  detail: string;
  /** Where to go to act on it. Null when there is nothing to open. */
  href: string | null;
  /** Sort weight within a severity. Money where there is money, else 0. */
  weight: number;
}

const RANK: Record<Severity, number> = { critical: 0, warn: 1, info: 2 };
const QUIET_DAYS = 7;
const QUIET_MIN_GROSS = 50_000;

export async function getAttention(w: WhisperWindow): Promise<Signal[]> {
  const [status, pos, balances, recurring, counterparties] = await Promise.all([
    getWhisperStatus(),
    getNetPosition(),
    getBalanceHistory(w),
    prisma.whisperRecurring.findMany({ where: { status: "MISSED" } }),
    getCounterparties(w),
  ]);

  const out: Signal[] = [];

  // A break in the feed tie means a posting is missing or duplicated. Nothing else
  // in the estate detects that, so it outranks everything.
  for (const b of balances.breaks) {
    out.push({
      key: `break:${b.label}:${b.from}`,
      severity: "critical",
      title: `${b.label} balance disagrees with the posting feed`,
      detail: `${b.from} to ${b.to}, last drift ${b.drift}. A posting is missing or duplicated.`,
      href: "/admin/whisper/week",
      weight: Math.abs(Number(b.drift)),
    });
  }

  // A sync that is off or failing means every figure on every page is stale, and the
  // freshness pill alone is easy to read past.
  for (const j of status.jobs) {
    if (j.skipped) {
      out.push({
        key: `job:${j.name}`,
        severity: "warn",
        title: `${j.name} is not running`,
        detail: "The job reports skipped, so its data is frozen at the last real run.",
        href: "/admin/ops",
        weight: 0,
      });
    } else if (!j.ok) {
      out.push({
        key: `job:${j.name}`,
        severity: "critical",
        title: `${j.name} is failing`,
        detail: j.lastError?.slice(0, 160) ?? "No error recorded.",
        href: "/admin/ops",
        weight: 0,
      });
    }
  }

  for (const r of recurring) {
    out.push({
      key: `recurring:${r.id}`,
      severity: "warn",
      title: "Recurring payment missed",
      detail: `${r.counterparty}, expected ${r.nextExpected.toISOString().slice(0, 10)}, ${toMoneyString(money(r.medianAmount.toString()))} every ${r.periodDays.toString()}d.`,
      href: "/admin/whisper/recurring",
      weight: Math.abs(Number(r.medianAmount.toString())),
    });
  }

  // A large counterparty that has gone quiet is the shape of a relationship ending,
  // or of a payment nobody chased.
  const now = Date.now();
  for (const c of counterparties) {
    if (!c.lastSeen) continue;
    const days = Math.floor((now - c.lastSeen.getTime()) / 86_400_000);
    const gross = Math.abs(Number(c.gross));
    if (days < QUIET_DAYS || gross < QUIET_MIN_GROSS) continue;
    out.push({
      key: `quiet:${c.name}`,
      severity: "warn",
      title: `${c.name} quiet ${days} days`,
      detail: `${c.gross} gross over the period, last seen ${c.lastSeen.toISOString().slice(0, 10)}.`,
      href: `/admin/whisper/txns?counterparty=${encodeURIComponent(c.name)}`,
      weight: gross,
    });
  }

  if (pos.unmappedTypes.length > 0) {
    out.push({
      key: "unmapped",
      severity: "warn",
      title: "Unmapped site claim types",
      detail: `${pos.unmappedTypes.join(", ")} counted in neither own funds nor custodial.`,
      href: null,
      weight: 0,
    });
  }

  if (pos.missing.length > 0) {
    out.push({
      key: "missing",
      severity: "info",
      title: "Estate own funds is partial",
      detail: `Excludes ${pos.missing.join(", ")}, which have never synced.`,
      href: null,
      weight: 0,
    });
  }

  return out.sort((a, b) => RANK[a.severity] - RANK[b.severity] || b.weight - a.weight);
}
