"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { requireWrite } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { redriveMoneyOp, reconcileMoneyOps } from "@/lib/money/orchestrator";
import type { AdminActionState } from "@/components/admin/forms";

/**
 * Admin money-op actions. Re-drive and the reconcile pass only invoke the
 * orchestrator's own idempotent drive paths (frozen keys); acknowledge writes
 * review metadata only. None of them writes a money row's status directly.
 */

export async function redriveMoneyOpAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("money");
  const opId = String(formData.get("opId") ?? "").trim();
  if (!opId) return { error: "Missing op id." };
  const r = await redriveMoneyOp(opId);
  await audit(admin.id, "moneyop.redrive", { opId, ok: r.ok, ...(r.ok ? { status: r.status } : { error: r.error }) });
  revalidatePath("/admin/money");
  if (!r.ok) return { error: r.error };
  if (r.status === "SENT") return { message: "Sent." };
  return { message: "Re-driven; not yet confirmed. The worker keeps settling it." };
}

/**
 * Mark a terminal FAILED op reviewed so it leaves the badge and the needs-attention
 * queue. Guarded so only an unacknowledged FAILED row can be acknowledged; re-drive
 * clears the acknowledgment, so a fresh failure resurfaces.
 */
export async function acknowledgeMoneyOpAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("money");
  const opId = String(formData.get("opId") ?? "").trim();
  if (!opId) return { error: "Missing op id." };
  const updated = await prisma.moneyOp.updateMany({
    where: { id: opId, status: "FAILED", acknowledgedAt: null },
    data: { acknowledgedAt: new Date(), acknowledgedBy: admin.id },
  });
  if (updated.count === 0) return { error: "That op just changed. Reload and check its status." };
  await audit(admin.id, "moneyop.acknowledge", { opId });
  revalidatePath("/admin/money");
  return { message: "Acknowledged." };
}

export async function runReconcilePassAction(_prev: AdminActionState, _formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("money");
  const driven = await reconcileMoneyOps();
  await audit(admin.id, "moneyop.reconcile_pass", { driven });
  revalidatePath("/admin/money");
  return { message: driven === 0 ? "Nothing to drive." : `Drove ${driven} op${driven === 1 ? "" : "s"}.` };
}
