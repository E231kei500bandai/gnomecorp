import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { can, type Area } from "@/lib/rbac";
import type { Role } from "@/generated/prisma/enums";

/**
 * Defense-in-depth for money primitives: re-verify from the DB (not the request
 * session) that a user STILL holds write access to an area, throwing otherwise.
 * The per-action requireWrite() gate is the primary boundary; this is a second
 * check right before funds move, in case a primitive is ever reached another way.
 */
export async function assertWrite(userId: string, area: Area): Promise<void> {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (!u || !can(u.role, area, "write")) {
    throw new Error(`Forbidden: ${userId} lacks write access to ${area}.`);
  }
}

/**
 * Role rooted to a Minecraft account by the env allowlists, applied when an
 * account links (see verification.ts / link-reuse.ts). SUPER_ADMIN takes
 * precedence over ADMIN. Returns null to leave the user's role untouched.
 */
export function roleForLinkedUuid(uuid: string): Role | null {
  const u = uuid.toLowerCase();
  if (env.superAdminMcUuids().includes(u)) return "SUPER_ADMIN";
  if (env.adminMcUuids().includes(u)) return "ADMIN";
  return null;
}

/**
 * Reconcile the SUPER_ADMIN role against the SUPER_ADMIN_MC_UUIDS env allowlist:
 *  - PROMOTE: any user whose ACTIVE linked UUID is in the allowlist becomes the owner.
 *  - DEMOTE: any other SUPER_ADMIN (one elevated by a direct DB edit, or whose link
 *    no longer matches) is dropped to ADMIN: a privilege-escalation self-heal that
 *    keeps the unremovable-owner tier strictly controlled by infra config.
 *
 * Idempotent, and a no-op when the env var is unset (so an empty/missing value can
 * never demote the legitimate owner). This is what makes the owner role unremovable
 * from the in-app admin panel: the panel can't grant it, and drift is corrected here.
 */
export async function reconcileSuperAdmins(): Promise<{ promoted: number; demoted: number }> {
  const want = new Set(env.superAdminMcUuids());
  if (want.size === 0) return { promoted: 0, demoted: 0 };

  const links = await prisma.minecraftLink.findMany({
    where: { status: "ACTIVE" },
    select: { userId: true, uuid: true },
  });
  const ownerIds = links.filter((l) => want.has(l.uuid.toLowerCase())).map((l) => l.userId);

  const promoted = ownerIds.length
    ? (await prisma.user.updateMany({ where: { id: { in: ownerIds }, role: { not: "SUPER_ADMIN" } }, data: { role: "SUPER_ADMIN" } })).count
    : 0;

  // Demote any SUPER_ADMIN not backed by the allowlist. Guard the empty case with a
  // sentinel so `notIn: []` (which Prisma treats as "match all") doesn't surprise us.
  const demoted = (
    await prisma.user.updateMany({
      where: { role: "SUPER_ADMIN", id: { notIn: ownerIds.length ? ownerIds : ["__none__"] } },
      data: { role: "ADMIN" },
    })
  ).count;

  return { promoted, demoted };
}
