/**
 * Badge catalog for the gamification system. Badges are DERIVED from a user's
 * current stats/level/rank (no awards table) so they stay correct automatically.
 * A user may "feature" one earned badge (User.featuredBadge), validated here.
 * Pure + client-safe.
 *
 * Badges span both sides of GnomeStack: reading/supporting publications and
 * creating/publishing them.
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
  totalSupported: number; // net $ spent supporting publications
  purchaseCount: number; // subscriptions + passes + unlocks bought
  publicationsSubscribed: number; // distinct publications with any entitlement
  publicationsCreated: number; // publications the user owns
  postsPublished: number; // published posts across owned publications
  subscriberCount: number; // active paid subscribers across owned publications
  followerCount: number; // free followers across owned publications
  totalViews: number; // lifetime views across owned publications' posts
  totalLikes: number; // lifetime likes received across owned publications' posts
  rank: number | null; // all-time top-supporters rank (1-based), or null if unranked
}

type BadgeRule = Badge & { earned: (c: BadgeContext) => boolean };

const RULES: BadgeRule[] = [
  // Reader / supporter
  { id: "first-support", name: "First Support", description: "Subscribed to or unlocked your first publication.", icon: "🌱", earned: (c) => c.purchaseCount >= 1 },
  { id: "generous", name: "Generous", description: "Spent $100 or more supporting writers.", icon: "💚", earned: (c) => c.totalSupported >= 100 },
  { id: "patron", name: "Patron", description: "Spent $1,000 or more supporting writers.", icon: "🎁", earned: (c) => c.totalSupported >= 1000 },
  { id: "benefactor", name: "Benefactor", description: "Spent $10,000 or more supporting writers.", icon: "👑", earned: (c) => c.totalSupported >= 10000 },
  { id: "well-read", name: "Well Read", description: "Supported 3 different publications.", icon: "🤝", earned: (c) => c.publicationsSubscribed >= 3 },
  { id: "connoisseur", name: "Connoisseur", description: "Supported 10 different publications.", icon: "📚", earned: (c) => c.publicationsSubscribed >= 10 },
  // Creator
  { id: "publisher", name: "Publisher", description: "Launched your first publication.", icon: "✍️", earned: (c) => c.publicationsCreated >= 1 },
  { id: "prolific", name: "Prolific", description: "Published 10 posts.", icon: "📰", earned: (c) => c.postsPublished >= 10 },
  { id: "wordsmith", name: "Wordsmith", description: "Published 50 posts.", icon: "📝", earned: (c) => c.postsPublished >= 50 },
  { id: "magnetic", name: "Magnetic", description: "Drew 100 followers across your publications.", icon: "🧲", earned: (c) => c.followerCount >= 100 },
  { id: "popular", name: "Popular", description: "Reached 100 paid subscribers.", icon: "🔥", earned: (c) => c.subscriberCount >= 100 },
  { id: "luminary", name: "Luminary", description: "Reached 1,000 paid subscribers.", icon: "🌠", earned: (c) => c.subscriberCount >= 1000 },
  { id: "beloved", name: "Beloved", description: "Earned 500 likes across your posts.", icon: "❤️", earned: (c) => c.totalLikes >= 500 },
  { id: "viral", name: "Viral", description: "Reached 10,000 views across your posts.", icon: "📈", earned: (c) => c.totalViews >= 10000 },
  // Level
  { id: "seasoned", name: "Seasoned", description: "Reached level 10.", icon: "⭐", earned: (c) => c.level >= 10 },
  { id: "veteran", name: "Veteran", description: "Reached level 25.", icon: "🌟", earned: (c) => c.level >= 25 },
  { id: "greybeard", name: "Greybeard", description: "Reached level 50.", icon: "🧙", earned: (c) => c.level >= 50 },
  { id: "legend", name: "Legend", description: `Reached the max level, ${MAX_LEVEL}.`, icon: "🏆", earned: (c) => c.level >= MAX_LEVEL },
  // Rank
  { id: "podium", name: "Podium", description: "Ranked in the all-time top 3 supporters.", icon: "🥇", earned: (c) => c.rank != null && c.rank <= 3 },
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
