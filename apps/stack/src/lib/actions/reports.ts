"use server";

import { revalidatePath } from "next/cache";
import { requireActiveUser, requireWrite } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { rateLimit } from "@/lib/ratelimit";
import { audit } from "@/lib/audit";
import { notifyMany } from "@/lib/notifications";

export interface ReportState {
  error?: string;
  ok?: boolean;
  message?: string;
}

const TARGET_TYPES = new Set(["POST", "PUBLICATION", "COMMENT"]);

/** File a report against a post, publication, or comment. Reactive moderation:
 *  the row sits in /admin/reports until a moderator acts. */
export async function createReportAction(_prev: ReportState, formData: FormData): Promise<ReportState> {
  const user = await requireActiveUser();
  if (!rateLimit(`report:${user.id}`, 5, 10 * 60_000).ok) return { error: "Too many reports - wait a few minutes." };

  const targetType = String(formData.get("targetType") ?? "");
  const targetId = String(formData.get("targetId") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  if (!TARGET_TYPES.has(targetType) || !targetId) return { error: "Invalid report target." };
  if (reason.length < 10) return { error: "Say what's wrong (at least 10 characters)." };
  if (reason.length > 1000) return { error: "Keep the reason under 1000 characters." };

  // The target must exist; grab a label for the moderators while we're here.
  let label: string | null = null;
  if (targetType === "POST") {
    const p = await prisma.post.findUnique({ where: { id: targetId }, select: { title: true } });
    label = p ? `post "${p.title}"` : null;
  } else if (targetType === "PUBLICATION") {
    const p = await prisma.publication.findUnique({ where: { id: targetId }, select: { title: true } });
    label = p ? `publication "${p.title}"` : null;
  } else {
    const c = await prisma.postComment.findUnique({ where: { id: targetId }, select: { post: { select: { title: true } } } });
    label = c ? `comment on "${c.post.title}"` : null;
  }
  if (!label) return { error: "That content no longer exists." };

  await prisma.report.create({
    data: { reporterId: user.id, targetType: targetType as "POST" | "PUBLICATION" | "COMMENT", targetId, reason },
  });
  await audit({ actorType: "USER", actorId: user.id, action: "report.filed", targetType: targetType.toLowerCase(), targetId });

  // Notify everyone who can action reports: moderators + admins + the owner.
  const handlers = await prisma.user.findMany({
    where: { role: { in: ["MODERATOR", "ADMIN", "SUPER_ADMIN"] } },
    select: { id: true },
  });
  await notifyMany(
    handlers.map((a) => a.id),
    { type: "REPORT_FILED", title: `Reported: ${label}`, body: reason.slice(0, 140), href: "/admin/reports" },
  );

  revalidatePath("/admin/reports");
  return { ok: true, message: "Report sent." };
}

/** Close a report as resolved or dismissed, with an optional note (admin only). */
export async function resolveReportAction(_prev: ReportState, formData: FormData): Promise<ReportState> {
  const admin = await requireWrite("reports");
  const reportId = String(formData.get("reportId") ?? "");
  const outcome = String(formData.get("outcome") ?? "");
  const resolution = String(formData.get("resolution") ?? "").trim().slice(0, 1000) || null;
  if (outcome !== "RESOLVED" && outcome !== "DISMISSED") return { error: "Invalid outcome." };

  const updated = await prisma.report.updateMany({
    where: { id: reportId, status: "OPEN" },
    data: { status: outcome, resolvedById: admin.id, resolvedAt: new Date(), resolution },
  });
  if (updated.count === 0) return { error: "Already handled." };
  await audit({ actorType: "ADMIN", actorId: admin.id, action: `report.${outcome.toLowerCase()}`, targetType: "report", targetId: reportId });
  revalidatePath("/admin/reports");
  return { ok: true, message: outcome === "RESOLVED" ? "Marked resolved." : "Dismissed." };
}
