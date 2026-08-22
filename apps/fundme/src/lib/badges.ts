/**
 * Badge catalog for the gamification system. Badges are DERIVED from a user's
 * current stats/level/rank (no awards table) so they stay correct automatically.
 * A user may "feature" one earned badge (User.featuredBadge), validated here.
 * Pure + client-safe.
 */

import { MAX_LEVEL } from "@/lib/xp";

export interface Badge {
  id: string;
  name: string;
  description: string;
  icon: string;
}

export interface BadgeContext {
  level: number;
  totalContributed: number; // net $ given
  contributionCount: number;
  campaignsBacked: number; // distinct campaigns
  rank: number | null; // all-time leaderboard rank (1-based), or null if unranked
}

type BadgeRule = Badge & { earned: (c: BadgeContext) => boolean };

const RULES: BadgeRule[] = [
  // Giving: a grove that grows the more you put in.
  { id: "first-gift", name: "First Sprout", description: "Made your first contribution.", icon: "🌱", earned: (c) => c.contributionCount >= 1 },
  { id: "generous", name: "Greenthumb", description: "Given $100 across all campaigns.", icon: "🌿", earned: (c) => c.totalContributed >= 100 },
  { id: "philanthropist", name: "Grovekeeper", description: "Given $1,000 across all campaigns.", icon: "🌳", earned: (c) => c.totalContributed >= 1000 },
  { id: "patron", name: "Heartwood", description: "Given $10,000 across all campaigns.", icon: "🪵", earned: (c) => c.totalContributed >= 10000 },
  { id: "oldgrowth", name: "Old-Growth", description: "Given $100,000 across all campaigns.", icon: "🌲", earned: (c) => c.totalContributed >= 100000 },
  // Breadth: spreading support around.
  { id: "supporter", name: "Pollinator", description: "Backed 3 different campaigns.", icon: "🐝", earned: (c) => c.campaignsBacked >= 3 },
  { id: "pillar", name: "Mycelium", description: "Backed 10 different campaigns.", icon: "🍄", earned: (c) => c.campaignsBacked >= 10 },
  { id: "keystone", name: "Keystone", description: "Backed 25 different campaigns.", icon: "🪨", earned: (c) => c.campaignsBacked >= 25 },
  // The journey: level milestones.
  { id: "seasoned", name: "Lamplighter", description: "Reached level 10.", icon: "🪔", earned: (c) => c.level >= 10 },
  { id: "veteran", name: "Wayfarer", description: "Reached level 25.", icon: "🧭", earned: (c) => c.level >= 25 },
  { id: "greybeard", name: "Greybeard", description: "Reached level 50.", icon: "🧙", earned: (c) => c.level >= 50 },
  { id: "legend", name: "Grandgnome", description: `Reached the max level, ${MAX_LEVEL}.`, icon: "👑", earned: (c) => c.level >= MAX_LEVEL },
  // The leaderboard.
  { id: "podium", name: "Podium", description: "Stood in the all-time top 3.", icon: "🥇", earned: (c) => c.rank != null && c.rank <= 3 },
];

const pub = (r: BadgeRule): Badge => ({ id: r.id, name: r.name, description: r.description, icon: r.icon });

/** The full catalog (for showing locked + earned). */
export const BADGES: Badge[] = RULES.map(pub);

/** The badges a user has currently earned, in catalog order. */
export function badgesFor(ctx: BadgeContext): Badge[] {
  return RULES.filter((r) => r.earned(ctx)).map(pub);
}

export function findBadge(id: string | null | undefined): Badge | undefined {
  return id ? BADGES.find((b) => b.id === id) : undefined;
}

/** A featured badge is only valid (renderable) if it's currently earned. */
export function isBadgeEarned(id: string | null | undefined, ctx: BadgeContext): boolean {
  return !!id && badgesFor(ctx).some((b) => b.id === id);
}
