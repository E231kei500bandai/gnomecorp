import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";

/**
 * Append an immutable audit record. Actions are dot-namespaced ("campaign.hold",
 * "role.grant", "setting.change"); actor is a user id, "system", or "service:<site>".
 * Failures here must never break the caller.
 */
export async function audit(actor: string | null, action: string, detail?: Prisma.InputJsonValue): Promise<void> {
  try {
    await prisma.auditLog.create({ data: { actor, action, detail } });
  } catch (err) {
    console.error("[audit] failed to write audit log", action, err);
  }
}
