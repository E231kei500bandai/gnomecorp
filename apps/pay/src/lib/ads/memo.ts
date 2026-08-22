import { Decimal } from "@/lib/money";
import { toMoneyString } from "@/lib/money";
import { CAMPAIGN_NAME_IN_MEMO_MAX, MEMO_MAX } from "./constants";

/**
 * Payout memo shown in the recipient's in-game transaction feed. It answers
 * "which campaign paid me, for what, when". The campaign name is
 * advertiser-controlled, so it is stripped of newlines/control chars and
 * length-capped before interpolation. DCAPI's real memo cap is undocumented, so
 * the whole string is also clamped to MEMO_MAX.
 */

/** Remove control chars / newlines and collapse whitespace; then hard-cap. */
export function sanitizeForMemo(raw: string, max: number): string {
  const cleaned = raw
    .replace(/\p{Cc}+/gu, " ") // control chars incl. newlines/tabs
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > max ? cleaned.slice(0, max).trimEnd() : cleaned;
}

export interface PayoutMemoInput {
  campaignName: string;
  campaignId: string;
  impressions: number;
  hourKey: string; // "YYYY-MM-DDTHH"
  amount: Decimal;
}

export function formatPayoutMemo(i: PayoutMemoInput): string {
  const name = sanitizeForMemo(i.campaignName, CAMPAIGN_NAME_IN_MEMO_MAX) || "campaign";
  const idPrefix = i.campaignId.slice(0, 8);
  const memo =
    `GnomeBeacon payout: ${name} (${idPrefix}), ${i.impressions} views, ` +
    `hour ${i.hourKey} UTC, 50% share $${toMoneyString(i.amount)}`;
  return memo.length > MEMO_MAX ? memo.slice(0, MEMO_MAX).trimEnd() : memo;
}
