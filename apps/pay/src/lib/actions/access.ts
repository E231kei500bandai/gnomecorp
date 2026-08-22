"use server";

import { revalidatePath } from "next/cache";
import { requireWrite } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import type { AdminActionState } from "@/components/admin/forms";

/**
 * Grant or revoke the operational ADMIN role (SUPER_ADMIN only). The owner role
 * is rooted in the SUPER_ADMIN_MC_UUIDS env allowlist (see roles.ts) and can
 * never be granted, revoked or modified here.
 */
export async function setRoleAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const actor = await requireWrite("access");
  const userId = String(formData.get("userId") ?? "").trim();
  const role = String(formData.get("role") ?? "").trim();

  if (!userId) return { error: "Missing user id." };
  if (role !== "ADMIN" && role !== "USER") return { error: "Only admin can be granted or revoked here." };
  if (userId === actor.id) return { error: "You cannot change your own role." };

  const target = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (!target) return { error: "User not found." };
  if (target.role === "SUPER_ADMIN") return { error: "The owner role is locked. It is set in server config." };
  if (target.role === role) return { error: role === "ADMIN" ? "Already an admin." : "Not an admin." };

  await prisma.user.update({ where: { id: userId }, data: { role } });
  await audit(actor.id, role === "ADMIN" ? "role.grant" : "role.revoke", {
    userId,
    from: target.role,
    to: role,
  });
  revalidatePath("/admin/access");
  return { message: role === "ADMIN" ? "Admin granted." : "Admin revoked." };
}
