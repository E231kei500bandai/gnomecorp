import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import type { ReportStatus } from "@/generated/prisma/enums";

/** A report row for the moderator queue, with its target label resolved. */
export interface ReportRow {
  id: string;
  status: string;
  targetType: string;
  targetLabel: string;
  targetHref: string | null;
  reason: string;
  reporterName: string;
  createdAt: string;
  resolution: string | null;
  resolvedAt: string | null;
}

export const REPORT_STATUSES = ["OPEN", "RESOLVED", "DISMISSED"];

function reporterName(r: { name: string | null; minecraftLink: { playerName: string } | null }): string {
  return r.minecraftLink?.playerName || r.name?.trim() || "A gnome";
}

/** Reports filtered by status (default OPEN), newest first, with target labels. */
export async function getReportQueue(status: string = "OPEN"): Promise<ReportRow[]> {
  const wanted: ReportStatus = (REPORT_STATUSES.includes(status) ? status : "OPEN") as ReportStatus;
  const rows = await prisma.report.findMany({
    where: { status: wanted },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: {
      id: true,
      status: true,
      targetType: true,
      targetId: true,
      reason: true,
      resolution: true,
      resolvedAt: true,
      createdAt: true,
      reporter: { select: { name: true, minecraftLink: { select: { playerName: true } } } },
    },
  });

  // Resolve target labels in bulk (no FK on targetId, so look them up).
  const campaignIds = rows.filter((r) => r.targetType === "CAMPAIGN").map((r) => r.targetId);
  const userIds = rows.filter((r) => r.targetType === "USER").map((r) => r.targetId);
  const [campaigns, users] = await Promise.all([
    campaignIds.length
      ? prisma.campaign.findMany({ where: { id: { in: campaignIds } }, select: { id: true, title: true, slug: true } })
      : Promise.resolve([]),
    userIds.length
      ? prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true, minecraftLink: { select: { playerName: true } } },
        })
      : Promise.resolve([]),
  ]);
  const cById = new Map(campaigns.map((c) => [c.id, c]));
  const uById = new Map(users.map((u) => [u.id, u]));

  return rows.map((r) => {
    let targetLabel = "(deleted)";
    let targetHref: string | null = null;
    if (r.targetType === "CAMPAIGN") {
      const c = cById.get(r.targetId);
      if (c) {
        targetLabel = c.title;
        targetHref = `/c/${c.slug}`;
      }
    } else {
      const u = uById.get(r.targetId);
      if (u) targetLabel = u.minecraftLink?.playerName || u.name?.trim() || u.id.slice(0, 8);
    }
    return {
      id: r.id,
      status: r.status,
      targetType: r.targetType,
      targetLabel,
      targetHref,
      reason: r.reason,
      reporterName: reporterName(r.reporter),
      createdAt: r.createdAt.toISOString(),
      resolution: r.resolution,
      resolvedAt: r.resolvedAt ? r.resolvedAt.toISOString() : null,
    };
  });
}

/** Count of OPEN reports; drives the admin nav badge. */
export async function countOpenReports(): Promise<number> {
  return prisma.report.count({ where: { status: "OPEN" } });
}
