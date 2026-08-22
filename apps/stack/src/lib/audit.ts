import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";

type ActorType = "SYSTEM" | "USER" | "ADMIN";

export interface AuditEntry {
  actorType: ActorType;
  actorId?: string;
  action: string;
  targetType?: string;
  targetId?: string;
  data?: Prisma.InputJsonValue;
}

/** Append an immutable audit record. Failures here must never break the caller. */
export async function audit(entry: AuditEntry): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        actorType: entry.actorType,
        actorId: entry.actorId,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId,
        data: entry.data,
      },
    });
  } catch (err) {
    console.error("[audit] failed to write audit log", entry.action, err);
  }
}
