import { levelForXp } from "@/lib/xp";
import { resolveColor, resolveEffect } from "@/lib/cosmetics";
import type { Prisma } from "@/generated/prisma/client";

/**
 * Shared view-model for rendering a user's name with their unlocked cosmetics
 * (level-gated color + effect + featured badge). Pure helpers reused by the
 * publication, post, and profile read layers so the styling stays consistent.
 */

export interface NameCosmetics {
  level: number;
  color: string | null; // resolved cosmetic id or null (plain)
  effect: string | null;
  featuredBadgeId: string | null;
}

/** Prisma select fragment for the fields toCosmetics needs. */
export const userCosmeticSelect = {
  xp: true,
  nameColor: true,
  nameEffect: true,
  featuredBadge: true,
} satisfies Prisma.UserSelect;

export function toCosmetics(u: {
  xp: number;
  nameColor: string | null;
  nameEffect: string | null;
  featuredBadge: string | null;
}): NameCosmetics {
  const level = levelForXp(u.xp);
  return {
    level,
    color: resolveColor(u.nameColor, level),
    effect: resolveEffect(u.nameEffect, level),
    featuredBadgeId: u.featuredBadge,
  };
}

/** Resolve a user's public display name with sensible fallbacks. */
export function displayNameOf(u: {
  displayName: string | null;
  name: string | null;
  minecraftLink: { playerName: string } | null;
}): string {
  return u.displayName?.trim() || u.minecraftLink?.playerName || u.name?.trim() || "A gnome";
}
