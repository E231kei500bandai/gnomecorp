import type { Role } from "@/generated/prisma/enums";

/**
 * Role-based access control: the single source of truth for "which role may
 * read/write which admin area". These are capability sets, not numeric tiers: the
 * roles don't form a clean ladder (MODERATOR is a narrow reports-only vertical, while
 * the staff/legal roles are read-broad/write-none). Gates live in src/lib/auth.ts
 * (requireArea / requireWrite); pages use `can()` to conditionally render the
 * mutating forms.
 */

export type Area =
  | "overview"
  | "campaigns"
  | "treasury"
  | "deposits"
  | "withdrawals"
  | "ledger"
  | "players"
  | "reports"
  | "audit"
  | "financials"
  | "settings"
  | "adminMgmt";

export type Verb = "read" | "write";

/** Canonical route for each admin area (nav hrefs + landing redirects). */
export const AREA_HREF: Record<Area, string> = {
  overview: "/admin",
  campaigns: "/admin/campaigns",
  treasury: "/admin/treasury",
  deposits: "/admin/deposits",
  withdrawals: "/admin/withdrawals",
  ledger: "/admin/ledger",
  players: "/admin/players",
  reports: "/admin/reports",
  audit: "/admin/audit",
  financials: "/admin/financials",
  settings: "/admin/settings",
  adminMgmt: "/admin/access",
};

/** Sidebar order, used to filter the nav to a role's readable areas. */
export const AREA_ORDER: Area[] = [
  "overview",
  "campaigns",
  "treasury",
  "deposits",
  "withdrawals",
  "ledger",
  "players",
  "reports",
  "audit",
  "financials",
  "settings",
  "adminMgmt",
];

// Read-only "see everything the owner does operationally" set (NO settings, NO
// admin management). NETWORK_STAFF + GOVERNMENT_OFFICIAL get exactly this.
const STAFF_READ: Area[] = [
  "overview",
  "campaigns",
  "treasury",
  "deposits",
  "withdrawals",
  "ledger",
  "players",
  "reports",
  "audit",
  "financials",
];

// Operational areas an ADMIN may WRITE. ledger + audit are read-only for every
// role (there is nothing to mutate there), so they're absent here.
const ADMIN_WRITE: Area[] = ["overview", "campaigns", "treasury", "deposits", "withdrawals", "players", "reports", "settings"];
// ledger + audit + financials are read-only for every role (nothing to mutate), so
// they're absent from ADMIN_WRITE.
const ADMIN_READ: Area[] = [...ADMIN_WRITE, "ledger", "audit", "financials"];

function readonly(areas: Area[]): Partial<Record<Area, Verb[]>> {
  const m: Partial<Record<Area, Verb[]>> = {};
  for (const a of areas) m[a] = ["read"];
  return m;
}

function readWrite(readAreas: Area[], writeAreas: Area[]): Partial<Record<Area, Verb[]>> {
  const m: Partial<Record<Area, Verb[]>> = {};
  for (const a of readAreas) m[a] = ["read"];
  for (const a of writeAreas) m[a] = ["read", "write"];
  return m;
}

const MATRIX: Record<Role, Partial<Record<Area, Verb[]>>> = {
  USER: {},
  MODERATOR: { reports: ["read", "write"] }, // reports only: nothing else, not even the overview
  NETWORK_STAFF: readonly(STAFF_READ),
  GOVERNMENT_OFFICIAL: readonly(STAFF_READ), // identical scope to NETWORK_STAFF; kept distinct for audit labeling
  LEGAL: readonly(STAFF_READ), // read-only across operational areas; excludes site control and admin management
  ADMIN: readWrite(ADMIN_READ, ADMIN_WRITE),
  SUPER_ADMIN: readWrite([...ADMIN_READ, "adminMgmt"], [...ADMIN_WRITE, "adminMgmt"]),
};

/** Can `role` perform `verb` on `area`? The load-bearing authz check. */
export function can(role: Role, area: Area, verb: Verb): boolean {
  return MATRIX[role]?.[area]?.includes(verb) ?? false;
}

/** Does this role have ANY admin-panel access at all? (gates the /admin layout) */
export function canSeeAnyAdmin(role: Role): boolean {
  return Object.keys(MATRIX[role] ?? {}).length > 0;
}

/** Site-wide admin: an operational ADMIN or the owner SUPER_ADMIN. Use for any
 *  capability gate or admin-only UI the owner must also pass. Null-safe so it can
 *  take `user?.role` directly. */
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
