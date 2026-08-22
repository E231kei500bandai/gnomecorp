import { Decimal, floorMoney, money, type MoneyInput } from "@/lib/money";

/**
 * Platform fee model for GnomeStack.
 *
 * GnomeCorp takes NO fee: creators keep 100% of every paid transaction (a
 * subscription charge, a prepaid pass, or a single-post unlock). The reader pays
 * `gross`, the publication nets the full `gross`, and the fee is 0. The fee
 * plumbing is kept so a fee could be reintroduced by changing the rate, and so
 * historical FEE ledger postings stay valid.
 *
 * This module is PURE and client-safe (only depends on money.ts -> decimal.js),
 * so purchase UIs can import `feeSplit` to preview the split live. The
 * authoritative ledger postings live in src/lib/actions/purchase.ts and reuse
 * these same numbers.
 */

export const PLATFORM_FEE_RATE = new Decimal("0"); // no platform fee
export const PLATFORM_FEE_PCT = 0;

/** The platform fee on a gross amount (currently 0), floored to cents. */
export function platformFee(gross: MoneyInput): Decimal {
  return floorMoney(money(gross).times(PLATFORM_FEE_RATE));
}

export interface FeeSplit {
  gross: Decimal; // what the reader pays (leaves their wallet)
  fee: Decimal; // platform fee (currently 0)
  net: Decimal; // what the publication's escrow receives (= gross)
}

/** Resolve the money split for a purchase: net = gross - fee. */
export function feeSplit(gross: MoneyInput): FeeSplit {
  const g = money(gross);
  const fee = platformFee(g);
  return { gross: g, fee, net: g.minus(fee) };
}
