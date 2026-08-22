/**
 * XP and levels for the contributor gamification system. Pure and client-safe
 * (no imports), so it's usable in server actions, server components, and the
 * browser alike.
 *
 * XP is driven by net dollars contributed: a contribution grants ~1 XP per $1 of
 * net (what the campaign received), min 1 so every gift counts. Levels run 1..100
 * on a smooth power curve (cheap early, steep late), normalized so reaching the
 * max level takes a cumulative $1,000,000 contributed.
 */

export const MAX_LEVEL = 100;
// Cumulative XP (≈ net $ given) to reach the max level. XP is ~1 per $1 net, so
// the curve is anchored so level 100 = 1,000,000 XP = $1,000,000 contributed.
const MAX_LEVEL_XP = 1_000_000;
const CURVE_EXP = 2.5;

/** XP earned for a single contribution from its net amount. Min 1; 0 for non-positive. */
export function xpForContribution(net: number | string): number {
  const n = typeof net === "string" ? parseFloat(net) : net;
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(1, Math.round(n));
}

/** Cumulative XP required to REACH `level` (level 1 = 0; MAX_LEVEL = MAX_LEVEL_XP). Monotonic. */
export function xpForLevel(level: number): number {
  if (level <= 1) return 0;
  const capped = Math.min(level, MAX_LEVEL);
  return Math.round(MAX_LEVEL_XP * Math.pow((capped - 1) / (MAX_LEVEL - 1), CURVE_EXP));
}

/** The level (1..MAX_LEVEL) for a given XP total. */
export function levelForXp(xp: number): number {
  const x = Number.isFinite(xp) ? Math.max(0, Math.floor(xp)) : 0;
  let level = 1;
  for (let l = 2; l <= MAX_LEVEL; l++) {
    if (xpForLevel(l) <= x) level = l;
    else break;
  }
  return level;
}

export interface LevelProgress {
  level: number;
  xp: number;
  isMax: boolean;
  currentLevelXp: number; // XP threshold for the current level
  nextLevelXp: number; // XP threshold for the next level (== currentLevelXp at max)
  intoLevel: number; // XP earned past the current level threshold
  neededForNext: number; // XP span of the current level (0 at max)
  pct: number; // 0..100 progress toward the next level (100 at max)
}

/** Full progress breakdown for rendering a level + XP bar. */
export function levelProgress(xp: number): LevelProgress {
  const x = Number.isFinite(xp) ? Math.max(0, Math.floor(xp)) : 0;
  const level = levelForXp(x);
  const isMax = level >= MAX_LEVEL;
  const currentLevelXp = xpForLevel(level);
  const nextLevelXp = isMax ? currentLevelXp : xpForLevel(level + 1);
  const intoLevel = x - currentLevelXp;
  const neededForNext = isMax ? 0 : nextLevelXp - currentLevelXp;
  const pct = isMax || neededForNext <= 0 ? 100 : Math.max(0, Math.min(100, Math.round((intoLevel / neededForNext) * 100)));
  return { level, xp: x, isMax, currentLevelXp, nextLevelXp, intoLevel, neededForNext, pct };
}
