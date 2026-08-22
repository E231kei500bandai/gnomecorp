import type { Role } from "@/generated/prisma/enums";

/**
 * Role-based access control: the single source of truth for "which role may
 * read/write which studio area". Gates live in src/lib/auth.ts (requireArea /
 * requireWrite); pages use `can()` to decide whether to render a mutating form.
 * Ported from apps/pay/src/lib/rbac.ts, with one structural difference.
 *
 * That difference is PRODUCER. Pay's matrix is flat (ADMIN gets everything but
 * access); radio needs a second voice who can upload, record and script
 * WITHOUT seeing operational controls, kill switches, job queues or role
 * management. Build the carve-out before the second person exists: retrofitting
 * it means reworking every mutation.
 */

export type Area =
  /** The cart wall: tracks, imaging, cue points, loudness. */
  | "library"
  /** Clocks, the grid, categories, rotation rules, scripts. */
  | "programming"
  /** The compiled broadcast log and the emergency surfaces over it. */
  | "log"
  /** Submission queue, rights claims, QC. */
  | "review"
  /** Jobs, quarantine, kill switches, audit, as-run export. */
  | "ops"
  /** Role management. */
  | "access";

export type Verb = "read" | "write";

/** Canonical route for each area (nav hrefs + landing redirects). */
export const AREA_HREF: Record<Area, string> = {
  library: "/admin/library",
  programming: "/admin/clocks",
  log: "/admin/log",
  review: "/admin/queue",
  ops: "/admin/ops",
  access: "/admin/access",
};

/** Human label per area, for nav and for the 403 text a denied route returns. */
export const AREA_LABEL: Record<Area, string> = {
  library: "Library",
  programming: "Programming",
  log: "Log",
  review: "Review",
  ops: "Ops",
  access: "Access",
};

/** Sidebar order, used to filter the nav to a role's readable areas. */
export const AREA_ORDER: Area[] = ["log", "library", "programming", "review", "ops", "access"];

const ADMIN_AREAS: Area[] = ["library", "programming", "log", "review", "ops"];

/** The three areas a producer owns outright. */
const PRODUCER_AREAS: Area[] = ["library", "programming", "review"];

function readWrite(areas: Area[]): Partial<Record<Area, Verb[]>> {
  const m: Partial<Record<Area, Verb[]>> = {};
  for (const a of areas) m[a] = ["read", "write"];
  return m;
}

const MATRIX: Record<Role, Partial<Record<Area, Verb[]>>> = {
  USER: {},
  PRODUCER: {
    ...readWrite(PRODUCER_AREAS),
    // Read-only on the log: a producer needs to see what their material is scheduled
    // against, but reordering, pinning and force-recompiling act on air in the next
    // few minutes, which is the operator's call.
    log: ["read"],
  },
  ADMIN: readWrite(ADMIN_AREAS),
  SUPER_ADMIN: readWrite([...ADMIN_AREAS, "access"]),
};

/** Can `role` perform `verb` on `area`? The load-bearing authz check. */
export function can(role: Role, area: Area, verb: Verb): boolean {
  return MATRIX[role]?.[area]?.includes(verb) ?? false;
}

/** Does this role have ANY studio access at all? (gates the /admin layout) */
export function canSeeAnyAdmin(role: Role): boolean {
  return Object.keys(MATRIX[role] ?? {}).length > 0;
}

/** Station-wide admin: an operational ADMIN or the owner SUPER_ADMIN. A PRODUCER is
 *  deliberately NOT one. Null-safe so it can take `user?.role` directly. */
export function isStationAdmin(role: Role | null | undefined): boolean {
  return role === "ADMIN" || role === "SUPER_ADMIN";
}

/** The areas this role may at least READ, in sidebar order, to filter the nav. */
export function readableAreas(role: Role): Area[] {
  return AREA_ORDER.filter((a) => can(role, a, "read"));
}

/** The landing area for a role with studio access (first readable area). */
export function landingArea(role: Role): Area | null {
  return readableAreas(role)[0] ?? null;
}
