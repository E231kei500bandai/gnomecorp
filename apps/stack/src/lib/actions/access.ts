"use server";

import { revalidatePath } from "next/cache";
import { requireWrite } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { resolveUserId } from "@/lib/user-search";
import { audit } from "@/lib/audit";
import type { Role } from "@/generated/prisma/enums";

export interface AccessState {
  error?: string;
  ok?: boolean;
  message?: string;
}

// Roles the owner may assign from the panel. SUPER_ADMIN is intentionally absent:
// the owner role is rooted in the SUPER_ADMIN_MC_UUIDS env allowlist and can never
// be granted or revoked through the UI. USER means "remove all access".
const ASSIGNABLE: readonly Role[] = ["USER", "MODERATOR", "NETWORK_STAFF", "GOVERNMENT_OFFICIAL", "LEGAL", "ADMIN"];

/**
 * Assign a role to a user (SUPER_ADMIN only). Four protections on the owner role:
 *  1. SUPER_ADMIN is rooted in env (see roles.ts), so this action never grants it.
 *  2. The panel refuses to GRANT super-admin (newRole not in ASSIGNABLE).
 *  3. The panel refuses to MODIFY an existing super-admin (target role check).
 *  4. The actor can't change their own role (no self-demote / lockout).
 * Every change is audited.
 */
export async function setRoleAction(_prev: AccessState, formData: FormData): Promise<AccessState> {
  const actor = await requireWrite("adminMgmt"); // SUPER_ADMIN only (see rbac matrix)

  const identifier = String(formData.get("userId") ?? "").trim();
  const newRole = String(formData.get("role") ?? "").trim() as Role;
  if (!identifier) return { error: "Pick a user first." };
  if (!ASSIGNABLE.includes(newRole)) return { error: "That role can't be assigned here." };

  const userId = await resolveUserId(identifier);
  if (!userId) return { error: "No user matches that identifier (name / uuid / discord / id)." };
  if (userId === actor.id) return { error: "You can't change your own role." };

  const target = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (!target) return { error: "User not found." };
  if (target.role === "SUPER_ADMIN") return { error: "The owner's role is locked; it's set in server config." };
  if (target.role === newRole) return { error: `Already ${humanRole(newRole)}.` };

  await prisma.user.update({ where: { id: userId }, data: { role: newRole } });
  await audit({
    actorType: "ADMIN",
    actorId: actor.id,
    action: "admin.role_set",
    targetType: "user",
    targetId: userId,
    data: { from: target.role, to: newRole },
  });
  revalidatePath("/admin/access");
  return {
    ok: true,
    message: newRole === "USER" ? "Access removed." : `Role set to ${humanRole(newRole)}.`,
  };
}

function humanRole(r: Role): string {
  return r.replace(/_/g, " ").toLowerCase();
}
