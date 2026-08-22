import type { Role } from "@/generated/prisma/enums";

/**
 * Role-based access control: the single source of truth for "which role may
 * read/write which admin area". Gates live in src/lib/auth.ts (requireArea /
 * requireWrite); pages use `can()` to conditionally render the mutating forms.
 * GnomePay's matrix is flat: ADMIN reads and writes every area except access
 * (role management) and whisper (estate analytics), which are SUPER_ADMIN only.
 */

export type Area =
  | "overview"
  | "ads"
  | "money"
  | "identity"
  | "audit"
  | "access"
  | "settings"
  | "ops"
  | "whisper";

export type Verb = "read" | "write";

/** Canonical route for each admin area (nav hrefs + landing redirects).
 *  `settings` has no page of its own: the kill-switch section lives on /admin/ops. */
export const AREA_HREF: Record<Area, string> = {
  overview: "/admin",
  ads: "/admin/ads",
  money: "/admin/money",
  identity: "/admin/identities",
  audit: "/admin/audit",
  access: "/admin/access",
  settings: "/admin/ops",
  ops: "/admin/ops",
  whisper: "/admin/whisper",
};

/** Sidebar order, used to filter the nav to a role's readable areas. */
export const AREA_ORDER: Area[] = [
  "overview",
  "whisper",
  "ads",
  "money",
  "identity",
  "audit",
  "settings",
  "ops",
  "access",
];

const ADMIN_AREAS: Area[] = ["overview", "ads", "money", "identity", "audit", "settings", "ops"];

function readWrite(areas: Area[]): Partial<Record<Area, Verb[]>> {
  const m: Partial<Record<Area, Verb[]>> = {};
  for (const a of areas) m[a] = ["read", "write"];
  return m;
}

const MATRIX: Record<Role, Partial<Record<Area, Verb[]>>> = {
  USER: {},
  ADMIN: readWrite(ADMIN_AREAS),
  SUPER_ADMIN: readWrite([...ADMIN_AREAS, "access", "whisper"]),
};

/** Can `role` perform `verb` on `area`? The load-bearing authz check. */
export function can(role: Role, area: Area, verb: Verb): boolean {
  return MATRIX[role]?.[area]?.includes(verb) ?? false;
}

/** Does this role have ANY admin-panel access at all? (gates the /admin layout) */
export function canSeeAnyAdmin(role: Role): boolean {
  return Object.keys(MATRIX[role] ?? {}).length > 0;
}

/** Site-wide admin: an operational ADMIN or the owner SUPER_ADMIN. Null-safe so it
 *  can take `user?.role` directly. */
export function isSiteAdmin(role: Role | null | undefined): boolean {
  return role === "ADMIN" || role === "SUPER_ADMIN";
}

/** The areas this role may at least READ, in sidebar order, to filter the nav. */
export function readableAreas(role: Role): Area[] {
  return AREA_ORDER.filter((a) => can(role, a, "read"));
}

/** The landing area for a role with admin access (first readable area). */
export function landingArea(role: Role): Area | null {
  return readableAreas(role)[0] ?? null;
}
