"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";

/**
 * Code a ledger transaction to an accounting line (expense vs capital
 * distribution) for the Statement of Activities. Used for manual firm outflows,
 * whose economic nature the ledger cannot infer (a government fine, a business
 * cost, and an owner draw all look identical). Gated on operational admin - the
 * financials area is read-only, and this is a bookkeeping write on top of the
 * immutable ledger.
 */
export async function setTxnCategoryAction(formData: FormData): Promise<void> {
  const me = await requireAdmin();
  const txnId = String(formData.get("txnId") ?? "").trim();
  const category = String(formData.get("category") ?? "").trim();
  const label = String(formData.get("label") ?? "").trim();
  const note = String(formData.get("note") ?? "").trim() || null;
  if (!txnId || (category !== "expense" && category !== "distribution") || !label) return;

  await prisma.txnCategory.upsert({
    where: { txnId },
    create: { txnId, category, label, note, createdById: me.id },
    update: { category, label, note },
  });
  await audit({
    actorType: "ADMIN",
    actorId: me.id,
    action: "txn.categorized",
    targetType: "ledgerTxn",
    targetId: txnId,
    data: { category, label, note },
  });
  revalidatePath("/admin/ledger");
  revalidatePath("/admin/financials");
}
