import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { money, toMoneyString, type Money } from "@/lib/money";
import type { WhisperWindow } from "./window";

/**
 * Balance history and the feed tie.
 *
 * Two numbers per account per day, from two different DCAPI endpoints:
 *   derivedClose   our own SUM(WhisperTxn.amount) up to end of day
 *   observedClose  the /balance read
 *
 * When they disagree, a posting is missing from the feed or arrived twice. That is
 * the only completeness detector the estate has, and it is worth being careful with
 * because it is easy to make it lie in both directions:
 *
 *   Backfilled rows prove nothing. They roll cachedBalance back through the same
 *   sum, so closing equals the balance by construction. They carry observedClose
 *   null and are never counted as a tie.
 *
 *   A single non-zero drift is not a finding. The balance is read after the feed
 *   drain, so a posting landing between the two reads shows as drift that is really
 *   a race. Only a run of two or more consecutive observed days that all disagree
 *   is surfaced.
 *
 * What it cannot catch: a misclassification. Relabelling a posting is invariant
 * under any sum, so the 42 mislabelled tax rows tie perfectly.
 */

export interface BalancePoint {
  day: string;
  derived: string;
  observed: string | null;
  drift: string | null;
}

export interface BalanceHistory {
  /** Estate total per day, derived. */
  totals: BalancePoint[];
  accounts: { accountId: number; label: string; points: BalancePoint[] }[];
  /** Days where an independent observation exists at all. */
  observedDays: number;
  /** Runs of 2+ consecutive observed days that disagree. Empty is the good state. */
  breaks: { label: string; from: string; to: string; drift: string }[];
  /** No observation yet anywhere, so the tie has not started producing evidence. */
  unproven: boolean;
}

export async function getBalanceHistory(w: WhisperWindow): Promise<BalanceHistory> {
  const [accounts, rows] = await Promise.all([
    prisma.whisperAccount.findMany({ orderBy: { label: "asc" } }),
    prisma.whisperAccountDay.findMany({
      where: { day: { gte: w.days[0] ?? "9999", lte: w.days[w.days.length - 1] ?? "0000" } },
      orderBy: [{ accountId: "asc" }, { day: "asc" }],
    }),
  ]);

  const label = new Map(accounts.map((a) => [a.accountId, a.label]));
  const byAccount = new Map<number, BalancePoint[]>();
  const totalByDay = new Map<string, Money>();
  let observedDays = 0;

  for (const r of rows) {
    const point: BalancePoint = {
      day: r.day,
      derived: toMoneyString(money(r.derivedClose.toString())),
      observed: r.observedClose === null ? null : toMoneyString(money(r.observedClose.toString())),
      drift: r.drift === null ? null : toMoneyString(money(r.drift.toString())),
    };
    if (!byAccount.has(r.accountId)) byAccount.set(r.accountId, []);
    byAccount.get(r.accountId)!.push(point);
    totalByDay.set(r.day, (totalByDay.get(r.day) ?? money(0)).plus(money(r.derivedClose.toString())));
    if (point.observed !== null) observedDays++;
  }

  // A break is two or more consecutive OBSERVED days that all disagree. Days with no
  // observation break the run rather than extending it: an outage is not evidence.
  const breaks: BalanceHistory["breaks"] = [];
  for (const [accountId, points] of byAccount) {
    let runStart: string | null = null;
    let runEnd: string | null = null;
    let runLast = money(0);
    let runLen = 0;
    const flush = () => {
      if (runLen >= 2 && runStart && runEnd) {
        breaks.push({ label: label.get(accountId) ?? String(accountId), from: runStart, to: runEnd, drift: toMoneyString(runLast) });
      }
      runStart = null;
      runEnd = null;
      runLen = 0;
    };
    for (const p of points) {
      if (p.drift === null || p.drift === "0.00") {
        flush();
        continue;
      }
      if (runStart === null) runStart = p.day;
      runEnd = p.day;
      runLast = money(p.drift);
      runLen++;
    }
    flush();
  }

  return {
    totals: [...totalByDay.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([day, v]) => ({ day, derived: toMoneyString(v), observed: null, drift: null })),
    accounts: [...byAccount.entries()].map(([accountId, points]) => ({
      accountId,
      label: label.get(accountId) ?? String(accountId),
      points,
    })),
    observedDays,
    breaks,
    unproven: observedDays === 0,
  };
}
