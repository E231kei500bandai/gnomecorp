import { twemojiCodepoints } from "@/lib/emoji-codepoints";

/**
 * The award catalog. Awards are emoji badges a reader buys to put on a post; the
 * money goes to the post's author. There are no names: the badge means whatever it
 * means to the sender. An award is identified by its Twemoji codepoint, which is
 * also stored on PostAward.awardKey, so a price change never rewrites history (the
 * paid amount is stored on the row at purchase time).
 *
 * Pure and client-safe (only depends on emoji-codepoints.ts), so the picker and the
 * price preview can import it directly. The vendoring script reads the same list to
 * fetch each badge's SVG.
 *
 * Prices run from 50 to 100000 in DemocracyCraft server dollars. To add a badge,
 * add a row here and run `npm run vendor:emoji`.
 */

export interface AwardDef {
  /** Twemoji codepoint stem, e.g. "1f48e". Stored on PostAward.awardKey. */
  key: string;
  /** The literal glyph, fed to <Emoji e={...} />. */
  emoji: string;
  /** Whole-dollar price (a money string, e.g. "50.00"). */
  price: string;
}

// [glyph, price] ordered low to high. Several badges share a price tier on purpose,
// so a sender picks the picture they like at the amount they want to give.
const RAW: readonly (readonly [string, number])[] = [
  // 50
  ["🌱", 50], ["🍀", 50], ["🪨", 50], ["🌼", 50], ["🍃", 50], ["🐌", 50],
  // 100
  ["🍯", 100], ["🐝", 100], ["🍓", 100], ["🌻", 100], ["🦋", 100], ["🍄", 100],
  // 250
  ["🔥", 250], ["🏮", 250], ["🦊", 250], ["🍂", 250], ["🌰", 250],
  // 500
  ["⭐", 500], ["🌙", 500], ["🦉", 500], ["🍷", 500], ["🎈", 500],
  // 1000
  ["🌟", 1000], ["🦌", 1000], ["🎁", 1000], ["🍾", 1000], ["🌷", 1000],
  // 2500
  ["🦚", 2500], ["🗝️", 2500], ["🪅", 2500], ["🌺", 2500], ["🦜", 2500],
  // 5000
  ["🏆", 5000], ["💐", 5000], ["🦢", 5000], ["🪙", 5000], ["🎏", 5000],
  // 10000
  ["💎", 10000], ["🐉", 10000], ["🏰", 10000], ["🦁", 10000], ["🎆", 10000],
  // 25000
  ["👑", 25000], ["🦄", 25000], ["🌋", 25000], ["🐲", 25000],
  // 50000
  ["🚀", 50000], ["🌌", 50000], ["☄️", 50000], ["🪐", 50000],
  // 100000
  ["🌞", 100000], ["🏛️", 100000], ["💫", 100000], ["🌠", 100000],
];

export const AWARD_CATALOG: readonly AwardDef[] = RAW.map(([emoji, price]) => ({
  key: twemojiCodepoints(emoji),
  emoji,
  price: price.toFixed(2),
}));

export const AWARD_BY_KEY: ReadonlyMap<string, AwardDef> = new Map(AWARD_CATALOG.map((a) => [a.key, a]));

/** Distinct price tiers, low to high, for grouping the picker grid. */
export const AWARD_TIERS: readonly number[] = [...new Set(RAW.map(([, p]) => p))].sort((a, b) => a - b);

/**
 * A custom-amount tip carries no badge from the catalog. It is stored with this
 * key and shown with a generic banknote glyph. The amount is the sender's choice,
 * clamped to [CUSTOM_TIP_MIN, CUSTOM_TIP_MAX].
 */
export const CUSTOM_AWARD_KEY = "custom";
export const CUSTOM_AWARD_EMOJI = "💵";
export const CUSTOM_TIP_MIN = 1; // dollars
export const CUSTOM_TIP_MAX = 100000; // dollars, matches the top badge

/** The glyph to render for a stored award row (catalog badge or custom tip). */
export function awardGlyph(awardKey: string): string {
  if (awardKey === CUSTOM_AWARD_KEY) return CUSTOM_AWARD_EMOJI;
  return AWARD_BY_KEY.get(awardKey)?.emoji ?? CUSTOM_AWARD_EMOJI;
}
