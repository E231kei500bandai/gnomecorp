import Decimal from "decimal.js";

/**
 * @gnomecorp/money - canonical decimal money helpers for the GnomeCorp estate.
 *
 * RULES (mirror the DemocracyCraft Treasury API and the DCAPI docs):
 *  - Money is ALWAYS a decimal value, never a JS `number` in transit.
 *  - The Treasury economy uses 2 decimal places. We do too: NUMERIC(18,2).
 *  - At the Prisma boundary we pass/read **strings** to avoid any dual-instance
 *    Decimal class mismatch between decimal.js and Prisma's bundled copy.
 *  - At the DCAPI boundary we always send decimal **strings** (the API coerces
 *    JS numbers but the spec - and our probing - warns against relying on it).
 *
 * Converged from the three per-app copies: keeps Stack's general-purpose group()
 * helper AND FundMe's MAX_AMOUNT overflow guard, so it is a strict superset of all
 * three. Behaviour of every shared function is byte-identical to the originals.
 */

export { Decimal };
export type Money = Decimal;
export type MoneyInput = string | number | Decimal;

export const SCALE = 2;
export const ZERO = new Decimal(0);

/**
 * Largest value a NUMERIC(18,2) money column can hold: 16 integer digits plus
 * 2 decimals (9,999,999,999,999,999.99). Amounts above this MUST be rejected at
 * validation time - otherwise Postgres throws a numeric-overflow error at insert
 * and the request 500s. This is the hard type limit, not a business cap.
 */
export const MAX_AMOUNT = new Decimal("9999999999999999.99");

/** Construct a Decimal from any accepted input. */
export function money(value: MoneyInput): Decimal {
  return new Decimal(value);
}

/** Round to cents. Default half-up; pass a mode to override. */
export function roundMoney(value: MoneyInput, rounding: Decimal.Rounding = Decimal.ROUND_HALF_UP): Decimal {
  return new Decimal(value).toDecimalPlaces(SCALE, rounding);
}

/** Round a fee DOWN so we never over-charge the player by a rounding cent. */
export function floorMoney(value: MoneyInput): Decimal {
  return new Decimal(value).toDecimalPlaces(SCALE, Decimal.ROUND_FLOOR);
}

/** Canonical 2dp string for storage and the DCAPI (e.g. "1.00", "275641.00"). */
export function toMoneyString(value: MoneyInput): string {
  return new Decimal(value).toFixed(SCALE);
}

/** Alias used at the DCAPI boundary to make intent obvious at call sites. */
export const toDcapiAmount = toMoneyString;

/**
 * Group the integer part of a numeric string with thousands separators, preserving
 * sign and any fractional part exactly (no float round-trip). General-purpose: unlike
 * formatMoney it does NOT force 2dp, so it also formats plain integer counts. For
 * money DISPLAY prefer formatMoney (which is just group(toMoneyString(value))).
 */
export function group(s: string | number): string {
  const str = typeof s === "number" ? String(s) : s;
  const neg = str.startsWith("-");
  const body = neg ? str.slice(1) : str;
  const [int, frac] = body.split(".");
  const g = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (neg ? "-" : "") + g + (frac != null ? "." + frac : "");
}

/**
 * Format a money value for DISPLAY with thousands separators, always 2dp
 * (e.g. "1,234.50", "-12,000.00"). Sign-preserving and float-free: it groups
 * the integer part as a string, so it stays exact even for large NUMERIC(18,2)
 * figures past Number's safe range.
 *
 * Presentation ONLY - the commas are not parseable, so never feed the result
 * back into money()/Prisma/the DCAPI. Use toMoneyString for storage/transport.
 */
export function formatMoney(value: MoneyInput): string {
  return group(toMoneyString(value));
}

/** Parse a money string from the DCAPI / DB into a Decimal. */
export function fromMoneyString(value: string): Decimal {
  return new Decimal(value);
}

/**
 * Validate user-supplied amount input. Returns a normalized Decimal or throws.
 * Rejects: non-finite, non-positive, more than 2 dp, NaN, and amounts past the
 * NUMERIC(18,2) type limit.
 */
export function parsePositiveAmount(input: string): Decimal {
  const trimmed = input.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
    throw new MoneyError("Amount must be a positive number with at most 2 decimal places.");
  }
  const d = new Decimal(trimmed);
  if (!d.isFinite() || d.lte(0)) {
    throw new MoneyError("Amount must be greater than zero.");
  }
  if (d.gt(MAX_AMOUNT)) {
    throw new MoneyError("That amount is too large.");
  }
  return d;
}

export function isPositive(value: MoneyInput): boolean {
  return new Decimal(value).gt(0);
}

export function gte(a: MoneyInput, b: MoneyInput): boolean {
  return new Decimal(a).gte(new Decimal(b));
}

export function eq(a: MoneyInput, b: MoneyInput): boolean {
  return new Decimal(a).eq(new Decimal(b));
}

/** Sum a list of money inputs. */
export function sum(values: MoneyInput[]): Decimal {
  return values.reduce<Decimal>((acc, v) => acc.plus(new Decimal(v)), new Decimal(0));
}

/**
 * Split `total` across weighted buckets pro-rata by weight, cents-exact. Used to apportion the
 * recurring server balance tax across held funds so every held dollar bears the same effective
 * rate and no bucket subsidizes another. Largest-remainder method: floor each proportional share
 * to cents, then hand the leftover cents to the buckets with the biggest fractional remainders,
 * never pushing a share above its weight.
 *
 * Guarantees:
 *  - `Σ shares == min(total, Σ weights)` (buckets never bear more than they hold);
 *  - `0 <= share_i <= weight_i` for every bucket;
 *  - deterministic (ties broken by input order);
 *  - buckets with `weight <= 0` are omitted.
 *
 * When `Σ weights < total` the shortfall (`total − Σ weights`) is NOT distributed here - the
 * caller decides who bears it (e.g. a deficit account). When `Σ weights >= total`, `Σ shares`
 * equals `total`.
 */
export function apportion(
  total: MoneyInput,
  weights: { id: string; weight: MoneyInput }[],
): { id: string; share: string }[] {
  const T = new Decimal(total);
  const cent = new Decimal("0.01");
  const rows = weights
    .map((w) => ({ id: w.id, weight: new Decimal(w.weight) }))
    .filter((w) => w.weight.gt(0));
  const totalWeight = rows.reduce<Decimal>((acc, w) => acc.plus(w.weight), ZERO);
  if (T.lte(0) || rows.length === 0 || totalWeight.lte(0)) return [];

  // Cap the distributable amount at the summed weights so no share can exceed its bucket.
  const distributable = Decimal.min(T, totalWeight);

  const shares = rows.map((w) => {
    const exact = distributable.times(w.weight).div(totalWeight);
    let share = exact.toDecimalPlaces(SCALE, Decimal.ROUND_DOWN);
    if (share.gt(w.weight)) share = w.weight;
    return { id: w.id, weight: w.weight, share, remainder: exact.minus(share) };
  });

  // Distribute the leftover cents (distributable − Σ floors) to the largest remainders first.
  let leftover = distributable.minus(shares.reduce<Decimal>((a, r) => a.plus(r.share), ZERO));
  for (const r of [...shares].sort((a, b) => b.remainder.comparedTo(a.remainder))) {
    if (leftover.lt(cent)) break;
    if (r.share.lt(r.weight)) {
      r.share = r.share.plus(cent);
      leftover = leftover.minus(cent);
    }
  }

  return shares.filter((r) => r.share.gt(0)).map((r) => ({ id: r.id, share: toMoneyString(r.share) }));
}

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}
