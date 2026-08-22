"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { requireWrite } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { formatMoney } from "@/lib/money";
import { setSetting, SETTING_KEYS } from "@/lib/settings";
import { runAdsReconcileSnapshot } from "@/lib/ads/reconcile-snapshot";
import { replayQuarantinedPosting } from "@/lib/ads/ingest";
import type { AdminActionState } from "@/components/admin/forms";

/** Run the ads reconcile pass now and persist a snapshot (same code the worker runs hourly). */
export async function runReconcileNowAction(_prev: AdminActionState, _formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("ops");
  const report = await runAdsReconcileSnapshot();
  await audit(admin.id, "reconcile.run", {
    ok: report.ok,
    snapshotted: report.snapshotted,
    driftCount: report.accountDrifts.length,
    solvent: report.solvent,
    surplus: report.surplus,
  });
  revalidatePath("/admin");
  revalidatePath("/admin/ops");
  if (!report.snapshotted) {
    return { error: "Reconcile ran but the Treasury float was unreadable, so no snapshot was written." };
  }
  if (!report.ok) {
    return {
      error: `Reconciled with problems: ${report.accountDrifts.length} account drift(s), solvent ${String(report.solvent)}.`,
    };
  }
  return { message: `Reconciled. Surplus $${formatMoney(report.surplus ?? "0")}.` };
}

/** Flip one of the AppSetting kill switches (ads_serving_paused and friends). */
export async function setSettingAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("settings");
  const key = String(formData.get("key") ?? "");
  const value = String(formData.get("value") ?? "");
  if (!(SETTING_KEYS as readonly string[]).includes(key)) return { error: "Unknown setting." };
  if (value !== "true" && value !== "false") return { error: "Value must be true or false." };
  await setSetting(key, value, admin.id);
  revalidatePath("/admin/ops");
  return { message: `${key} = ${value}. Takes effect within 15s.` };
}

/**
 * Mark a quarantined ingest posting handled. This records that an operator dealt
 * with it manually (e.g. booked an adjustment); it does NOT replay the posting.
 */
export async function resolveQuarantineAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("ops");
  const id = String(formData.get("id") ?? "");
  const note = String(formData.get("note") ?? "").trim();
  if (!id) return { error: "Missing id." };
  if (!note) return { error: "A note is required: record what was done about the posting." };

  const row = await prisma.adIngestQuarantine.findUnique({ where: { id }, select: { postingId: true, resolvedAt: true } });
  if (!row) return { error: "Quarantine row not found." };
  const updated = await prisma.adIngestQuarantine.updateMany({
    where: { id, resolvedAt: null },
    data: { resolvedAt: new Date(), resolvedBy: admin.id, note },
  });
  if (updated.count === 0) return { error: "Already resolved." };

  await audit(admin.id, "quarantine.resolve", { id, postingId: row.postingId, note });
  revalidatePath("/admin/ops");
  revalidatePath("/admin");
  return { message: "Resolved. The posting was not replayed." };
}

/**
 * Re-run a quarantined posting through the ingest pipeline (idempotent per posting
 * id). Success resolves the row; failure leaves it quarantined with the error shown.
 */
export async function replayQuarantineAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("ops");
  const id = String(formData.get("id") ?? "");
  if (!id) return { error: "Missing id." };

  const r = await replayQuarantinedPosting(id, admin.id);
  if (!r.ok) return { error: `Replay failed: ${r.error}` };

  await audit(admin.id, "quarantine.replay", { id, postingId: r.postingId, outcome: r.outcome });
  revalidatePath("/admin/ops");
  revalidatePath("/admin");
  return { message: `Replayed: ${r.outcome}.` };
}
