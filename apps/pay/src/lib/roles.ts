import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import type { Role } from "@/generated/prisma/enums";

/**
 * Role rooted to a Minecraft account by the env allowlists, applied when a
 * first-party link finalizes (see unify.ts) and by the worker's reconcileAdmins
 * self-heal. SUPER_ADMIN takes precedence over ADMIN. Returns null to leave the
 * user's role untouched.
 */
export function roleForLinkedUuid(mcUuid: string): Role | null {
  const u = mcUuid.toLowerCase();
  if (env.superAdminMcUuids().includes(u)) return "SUPER_ADMIN";
  if (env.adminMcUuids().includes(u)) return "ADMIN";
  return null;
}

/**
 * Reconcile roles against the env allowlists (worker, every 5 minutes):
 *  - PROMOTE: a user whose canonical Identity.mcUuid is ACTIVE-linked and listed in
 *    SUPER_ADMIN_MC_UUIDS becomes SUPER_ADMIN; listed in ADMIN_MC_UUIDS and still
 *    USER becomes ADMIN.
 *  - DEMOTE: only SUPER_ADMINs not backed by a NON-EMPTY SUPER_ADMIN_MC_UUIDS list
 *    drop to ADMIN. Manual ADMIN grants (via /admin/access or make-admin) are NEVER
 *    demoted here.
 *
 * Idempotent, and a no-op when both env vars are unset, so an empty/missing value
 * can never demote the legitimate owner.
 */
export async function reconcileAdmins(): Promise<{ promoted: number; demoted: number }> {
  const superWant = new Set(env.superAdminMcUuids());
  const adminWant = new Set(env.adminMcUuids());
  if (superWant.size === 0 && adminWant.size === 0) return { promoted: 0, demoted: 0 };

  const identities = await prisma.identity.findMany({
    where: { linkStatus: "ACTIVE", mcUuid: { not: null } },
    select: { discordId: true, mcUuid: true },
  });
  const superDiscord = identities.filter((i) => superWant.has(i.mcUuid!.toLowerCase())).map((i) => i.discordId);
  const adminDiscord = identities
    .filter((i) => adminWant.has(i.mcUuid!.toLowerCase()) && !superWant.has(i.mcUuid!.toLowerCase()))
    .map((i) => i.discordId);

  let promoted = 0;
  if (superDiscord.length) {
    promoted += (
      await prisma.user.updateMany({
        where: { discordId: { in: superDiscord }, role: { not: "SUPER_ADMIN" } },
        data: { role: "SUPER_ADMIN" },
      })
    ).count;
  }
  if (adminDiscord.length) {
    promoted += (
      await prisma.user.updateMany({
        where: { discordId: { in: adminDiscord }, role: "USER" },
        data: { role: "ADMIN" },
      })
    ).count;
  }

  // Demote any SUPER_ADMIN not backed by the allowlist, but ONLY when the list is
  // non-empty. Computed in JS (not notIn) so a null discordId can't dodge the check.
  let demoted = 0;
  if (superWant.size > 0) {
    const backed = new Set(superDiscord);
    const supers = await prisma.user.findMany({ where: { role: "SUPER_ADMIN" }, select: { id: true, discordId: true } });
    const strays = supers.filter((u) => !u.discordId || !backed.has(u.discordId)).map((u) => u.id);
    if (strays.length) {
      demoted = (
        await prisma.user.updateMany({ where: { id: { in: strays } }, data: { role: "ADMIN" } })
      ).count;
    }
  }

  return { promoted, demoted };
}
