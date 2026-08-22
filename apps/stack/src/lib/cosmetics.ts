/**
 * Cosmetic catalog for the gamification system: name colors and name effects,
 * each unlocked at a level. Pure data + helpers, client-safe. The actual visual
 * styling lives in CSS classes (gf-name-* / gf-fx-*) in src/app/globals.css.
 *
 * Unlocks are derived from a user's level (no per-user unlock table); a user's
 * equipped choice is stored as an id string on User.nameColor / User.nameEffect
 * and validated against the unlock level whenever it's applied.
 */

export interface Cosmetic {
  id: string;
  name: string;
  unlockLevel: number;
}

/**
 * Name colors, ascending by unlock level. Named for the things a gnome's garden
 * is made of (flowers, mushrooms, ore patina) rather than bare color words. `id`s
 * are stable keys (never renamed) so equipped cosmetics never break; only the
 * display name changes. "default" = the normal text color.
 */
export const NAME_COLORS: Cosmetic[] = [
  { id: "default", name: "Default", unlockLevel: 1 },
  { id: "emerald", name: "Clover", unlockLevel: 2 },
  { id: "gold", name: "Honey", unlockLevel: 3 },
  { id: "sky", name: "Cornflower", unlockLevel: 5 },
  { id: "rose", name: "Foxglove", unlockLevel: 7 },
  { id: "crimson", name: "Toadstool", unlockLevel: 10 },
  { id: "violet", name: "Nightshade", unlockLevel: 14 },
  { id: "teal", name: "Verdigris", unlockLevel: 18 },
  { id: "copper", name: "Copper", unlockLevel: 22 },
  { id: "frost", name: "Frostcap", unlockLevel: 38 },
  { id: "goldvein", name: "Goldvein", unlockLevel: 55 }, // animated gradient
  { id: "rainbow", name: "Aurora", unlockLevel: 70 }, // animated gradient (top)
];

/** Name effects, ascending by unlock level. Named for things that glow and drift
 *  in a forest at night. "none" = no effect. */
export const NAME_EFFECTS: Cosmetic[] = [
  { id: "none", name: "None", unlockLevel: 1 },
  { id: "glow", name: "Foxfire", unlockLevel: 8 },
  { id: "shimmer", name: "Quicksilver", unlockLevel: 15 },
  { id: "pulse", name: "Bloom", unlockLevel: 22 },
  { id: "ember", name: "Ember", unlockLevel: 30 },
  { id: "glint", name: "Starfall", unlockLevel: 36 },
  { id: "glitch", name: "Glitch", unlockLevel: 42 },
  { id: "prism", name: "Prism", unlockLevel: 48 },
];

export function findColor(id: string | null | undefined): Cosmetic | undefined {
  return id ? NAME_COLORS.find((c) => c.id === id) : undefined;
}

export function findEffect(id: string | null | undefined): Cosmetic | undefined {
  return id ? NAME_EFFECTS.find((c) => c.id === id) : undefined;
}

export function isUnlocked(cosmetic: Cosmetic | undefined, level: number): boolean {
  return !!cosmetic && level >= cosmetic.unlockLevel;
}

/**
 * Resolve an equipped color id to a renderable id, honoring the unlock level.
 * Returns null for default / unknown / not-yet-unlocked (render plain).
 */
export function resolveColor(id: string | null | undefined, level: number): string | null {
  const c = findColor(id);
  if (!c || c.id === "default" || !isUnlocked(c, level)) return null;
  return c.id;
}

export function resolveEffect(id: string | null | undefined, level: number): string | null {
  const e = findEffect(id);
  if (!e || e.id === "none" || !isUnlocked(e, level)) return null;
  return e.id;
}

/** CSS class for a resolved color id (or "" for plain). */
export function colorClass(id: string | null): string {
  return id ? `gf-name-${id}` : "";
}

/** CSS class for a resolved effect id (or "" for none). */
export function effectClass(id: string | null): string {
  return id ? `gf-fx-${id}` : "";
}
