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
 * is made of (flowers, mushrooms, ore patina) rather than bare color words.
 * `id`s are stable keys (never renamed) so equipped cosmetics never break; the
 * display name + level are what change. "default" = the normal text color.
 */
export const NAME_COLORS: Cosmetic[] = [
  { id: "default", name: "Default", unlockLevel: 1 },
  { id: "emerald", name: "Clover", unlockLevel: 2 },
  { id: "gold", name: "Honey", unlockLevel: 4 },
  { id: "sky", name: "Cornflower", unlockLevel: 7 },
  { id: "rose", name: "Foxglove", unlockLevel: 11 },
  { id: "crimson", name: "Toadstool", unlockLevel: 16 },
  { id: "copper", name: "Copper", unlockLevel: 22 },
  { id: "teal", name: "Verdigris", unlockLevel: 30 },
  { id: "violet", name: "Nightshade", unlockLevel: 40 },
  { id: "frost", name: "Frostcap", unlockLevel: 52 },
  { id: "rainbow", name: "Aurora", unlockLevel: 66 },
  { id: "goldvein", name: "Goldvein", unlockLevel: 84 },
];

/** Name effects, ascending by unlock level. Named for things that glow and drift
 *  in a forest at night. "none" = no effect. */
export const NAME_EFFECTS: Cosmetic[] = [
  { id: "none", name: "None", unlockLevel: 1 },
  { id: "glow", name: "Foxfire", unlockLevel: 6 },
  { id: "shimmer", name: "Quicksilver", unlockLevel: 14 },
  { id: "pulse", name: "Bloom", unlockLevel: 24 },
  { id: "ember", name: "Ember", unlockLevel: 36 },
  { id: "glint", name: "Starfall", unlockLevel: 50 },
  { id: "glitch", name: "Glitch", unlockLevel: 62 },
  { id: "prism", name: "Prism", unlockLevel: 72 },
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
