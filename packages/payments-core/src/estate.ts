import { parsePositiveAmount, toMoneyString } from "@gnomecorp/money";

/**
 * Credit a user's wallet for an inbound estate transfer (the destination leg of a
 * cross-site move: another Gnome firm has already sent the money into this firm's
 * account). This owns the idempotency + unique-violation-race orchestration; the app
 * supplies the actual DEPOSIT posting (EXTERNAL -> USER) and MoneyCredit record via
 * `apply`, and the dedupe lookup via `findExisting`, keyed by the GnomePay-supplied
 * idempotency key so a retried leg never double-credits.
 */

export interface EstateCreditResult {
  status: "SENT";
  amount: string;
}

export interface EstateCreditConfig {
  idempotencyKey: string;
  amountInput: string;
  /** Return the already-recorded credit for this key, or null. */
  findExisting: (idempotencyKey: string) => Promise<{ amount: string } | null>;
  /** Atomically post the EXTERNAL -> USER DEPOSIT and record the credit (keyed by the idempotency key). */
  apply: (amount: string) => Promise<void>;
  /** Fired once, after a fresh credit lands (audit). Not called on an idempotent replay. */
  onCredited?: (amount: string) => Promise<void>;
}

export async function creditUserBalance(config: EstateCreditConfig): Promise<EstateCreditResult> {
  const amount = toMoneyString(parsePositiveAmount(config.amountInput));

  const existing = await config.findExisting(config.idempotencyKey);
  if (existing) return { status: "SENT", amount: existing.amount };

  try {
    await config.apply(amount);
  } catch (e) {
    // Unique-violation race: another concurrent call already credited it.
    const dup = await config.findExisting(config.idempotencyKey);
    if (dup) return { status: "SENT", amount: dup.amount };
    throw e;
  }

  if (config.onCredited) await config.onCredited(amount);
  return { status: "SENT", amount };
}
