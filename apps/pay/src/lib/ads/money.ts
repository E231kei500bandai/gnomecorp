import { Decimal } from "@/lib/money";

/**
 * GnomeAds money helpers. Two scales coexist:
 *  - PRICES and advertiser balances are WHOLE CENTS in Decimal(18,2). Every ad
 *    clears at a whole-cent price (min $0.02), so advertiser-side math is exact.
 *  - PUBLISHER EARNINGS accrue in Decimal(18,3): a publisher's 50% of an odd-cent
 *    price ($0.03 -> $0.015) is a half-cent, exact at 3dp. Payouts settle at the
 *    whole-cent floor and carry the remainder (< $0.01) forward.
 *
 * Conservation is by construction: platformShare = price - publisherShare, so the
 * two halves always sum back to the price even for odd cents.
 */

/** True when `v` is a non-negative whole number of cents (no sub-cent part). */
export function isWholeCents(v: Decimal): boolean {
  return v.gte(0) && v.decimalPlaces() <= 2 && v.times(100).mod(1).isZero();
}

/**
 * Split a whole-cent price into the publisher's 50% (at 3dp) and the platform's
 * complementary share. `publisher + platform === price` exactly.
 */
export function splitShare(price: Decimal): { publisher: Decimal; platform: Decimal } {
  const publisher = price.div(2).toDecimalPlaces(3, Decimal.ROUND_DOWN);
  const platform = price.minus(publisher);
  return { publisher, platform };
}

/** Whole-cent floor of a 3dp accrual (what an hourly payout transfers). */
export function floorToCent(v: Decimal): Decimal {
  return v.toDecimalPlaces(2, Decimal.ROUND_DOWN);
}

/** Whole-cent ceiling (the final completion sweep, so nothing is stranded). */
export function ceilToCent(v: Decimal): Decimal {
  return v.toDecimalPlaces(2, Decimal.ROUND_UP);
}

/** Sub-cent remainder left in the accrual after paying the whole-cent floor. */
export function centRemainder(v: Decimal): Decimal {
  return v.minus(floorToCent(v));
}

/**
 * Read a Prisma Decimal (or string/number) into a decimal.js Decimal via its
 * string form, which avoids the dual-Decimal-instance mismatch flagged in money.ts.
 */
export function fromDb(v: { toString(): string } | string | number): Decimal {
  return new Decimal(v.toString());
}
