"use server";

import { revalidatePath } from "next/cache";
import { requireUser, requireWrite } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { rateLimit } from "@/lib/ratelimit";
import { audit } from "@/lib/audit";

export interface ReportState {
  error?: string;
  ok?: boolean;
  message?: string;
}

const TARGET_TYPES = new Set(["CAMPAIGN", "USER"]);

/**
 * File a report against a campaign or user (any signed-in user). Reactive
 * moderation: the row sits OPEN in /admin/reports until a moderator/admin acts.
 * Rate-limited to 5 per 10 minutes per user.
 */
export async function createReportAction(_prev: ReportState, formData: FormData): Promise<ReportState> {
  const user = await requireUser();
  if (!rateLimit(`report:${user.id}`, 5, 10 * 60_000).ok) return { error: "Too many reports. Wait a few minutes." };

  const targetType = String(formData.get("targetType") ?? "");
  const targetId = String(formData.get("targetId") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  if (!TARGET_TYPES.has(targetType) || !targetId) return { error: "Invalid report target." };
  if (reason.length < 10) return { error: "Say what's wrong (at least 10 characters)." };
  if (reason.length > 1000) return { error: "Keep the reason under 1000 characters." };
  if (targetType === "USER" && targetId === user.id) return { error: "You can't report yourself." };

  // The target must still exist.
  let exists = false;
  if (targetType === "CAMPAIGN") {
    exists = !!(await prisma.campaign.findUnique({ where: { id: targetId }, select: { id: true } }));
  } else {
    exists = !!(await prisma.user.findUnique({ where: { id: targetId }, select: { id: true } }));
  }
  if (!exists) return { error: "That content no longer exists." };

  await prisma.report.create({
    data: { reporterId: user.id, targetType: targetType as "CAMPAIGN" | "USER", targetId, reason },
  });
  await audit({ actorType: "USER", actorId: user.id, action: "report.filed", targetType: targetType.toLowerCase(), targetId });

  revalidatePath("/admin/reports");
  return { ok: true, message: "Report sent. Thank you, our team will review it." };
}

/** Close a report as resolved or dismissed, with an optional note (moderator+). */
export async function resolveReportAction(_prev: ReportState, formData: FormData): Promise<ReportState> {
  const actor = await requireWrite("reports");
  const reportId = String(formData.get("reportId") ?? "");
  const outcome = String(formData.get("outcome") ?? "");
  const resolution = String(formData.get("resolution") ?? "").trim().slice(0, 1000) || null;
  if (outcome !== "RESOLVED" && outcome !== "DISMISSED") return { error: "Invalid outcome." };

  const updated = await prisma.report.updateMany({
    where: { id: reportId, status: "OPEN" },
    data: { status: outcome, resolvedById: actor.id, resolvedAt: new Date(), resolution },
  });
  if (updated.count === 0) return { error: "Already handled. Refresh." };
  await audit({ actorType: "ADMIN", actorId: actor.id, action: `report.${outcome.toLowerCase()}`, targetType: "report", targetId: reportId });
  revalidatePath("/admin/reports");
  return { ok: true, message: outcome === "RESOLVED" ? "Marked resolved." : "Dismissed." };
}
