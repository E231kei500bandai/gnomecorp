import { Decimal, money, toMoneyString } from "@gnomecorp/money";

/**
 * The reconciliation invariant, shared across the estate:
 *
 *   realFirmBalance == sum(CLAIM account types) + inFlight
 *
 * where `inFlight` is the sum of outflows reserved internally (source -> EXTERNAL
 * already posted) whose firm-side debit hasn't landed yet (PENDING / NEEDS_RECONCILE).
 * EXTERNAL is excluded - it is the mirror account and nets to -realFirmBalance.
 *
 * The app fetches the raw figures (its own firm-balance read, ledger group-by, and
 * whichever payout models it has); THIS owns the one definition of the invariant +
 * the acceptance threshold, so "drift == 0.00" means the same thing everywhere.
 */

export interface ReconcileInput {
  /** Real Treasury firm-account balance (decimal string). */
  realFirmBalance: string;
  /** Ledger balances grouped by account type (decimal strings). */
  claimsByType: Array<{ type: string; balance: string }>;
  /** Sum of all reserved-but-not-yet-settled outflows (decimal string). */
  inFlightTotal: string;
  /** Account types that count as internal claims (e.g. USER/FEE/OPERATING/...). */
  claimTypes: ReadonlyArray<string>;
  /** ISO timestamp for the report (injected so this stays pure/deterministic). */
  checkedAt: string;
}

export interface ReconcileReport {
  realFirmBalance: string;
  internalClaims: string;
  inFlightWithdrawals: string;
  expected: string;
  drift: string; // realFirmBalance - expected
  ok: boolean;
  byType: Record<string, string>;
  checkedAt: string;
}

/** Tolerance for the drift check: below a tenth of a cent is exact for money purposes. */
export const RECONCILE_TOLERANCE = new Decimal("0.001");

export function buildReconcileReport(input: ReconcileInput): ReconcileReport {
  const realFirmBalance = money(input.realFirmBalance);
  const claimSet = new Set(input.claimTypes);

  const byType: Record<string, string> = {};
  let internalClaims = new Decimal(0);
  for (const row of input.claimsByType) {
    const sum = money(row.balance);
    byType[row.type] = toMoneyString(sum);
    if (claimSet.has(row.type)) {
      internalClaims = internalClaims.plus(sum);
    }
  }

  const inFlight = money(input.inFlightTotal);
  const expected = internalClaims.plus(inFlight);
  const drift = realFirmBalance.minus(expected);

  return {
    realFirmBalance: toMoneyString(realFirmBalance),
    internalClaims: toMoneyString(internalClaims),
    inFlightWithdrawals: toMoneyString(inFlight),
    expected: toMoneyString(expected),
    drift: toMoneyString(drift),
    ok: drift.abs().lte(RECONCILE_TOLERANCE),
    byType,
    checkedAt: input.checkedAt,
  };
}
