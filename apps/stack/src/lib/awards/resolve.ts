import { Decimal, money } from "@/lib/money";
import {
  AWARD_BY_KEY,
  CUSTOM_AWARD_EMOJI,
  CUSTOM_AWARD_KEY,
  CUSTOM_TIP_MAX,
  CUSTOM_TIP_MIN,
} from "@/lib/awards/catalog";

/**
 * Turns a submitted award choice (a catalog key, or "custom" plus a typed amount)
 * into a validated gross amount and glyph. Pure and client-safe, so the picker and
 * the server action share one validation path. The action is still the authority:
 * it re-resolves server side and the ledger guards the wallet balance.
 */

export interface ResolvedAward {
  awardKey: string;
  emoji: string;
  amount: Decimal; // gross, in dollars
}

export type AwardResolution = { ok: true; award: ResolvedAward } | { ok: false; error: string };

export function resolveAward(awardKey: string, customAmountRaw?: string | null): AwardResolution {
  if (awardKey === CUSTOM_AWARD_KEY) {
    const raw = (customAmountRaw ?? "").trim();
    if (!/^\d+(\.\d{1,2})?$/.test(raw)) return { ok: false, error: "Enter a tip amount in dollars." };
    const amount = money(raw);
    if (amount.lt(CUSTOM_TIP_MIN)) return { ok: false, error: `The smallest tip is $${CUSTOM_TIP_MIN}.` };
    if (amount.gt(CUSTOM_TIP_MAX)) return { ok: false, error: `The largest tip is $${CUSTOM_TIP_MAX.toLocaleString()}.` };
    return { ok: true, award: { awardKey: CUSTOM_AWARD_KEY, emoji: CUSTOM_AWARD_EMOJI, amount } };
  }
  const def = AWARD_BY_KEY.get(awardKey);
  if (!def) return { ok: false, error: "That award is not available." };
  return { ok: true, award: { awardKey: def.key, emoji: def.emoji, amount: money(def.price) } };
}
