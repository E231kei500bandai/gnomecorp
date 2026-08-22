import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { buildExportCsv, buildAuditCsv } from "@/lib/reports";

export async function GET(req: Request, { params }: { params: Promise<{ type: string }> }) {
  const user = await getCurrentUser();
  if (!user || !can(user.role, "audit", "read")) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  const { type } = await params;
  const sp = new URL(req.url).searchParams;
  // The audit export honors the trail filters and is COMPLETE (no row cap), so an
  // investigation/subpoena window can be pulled exactly. Other types stay as-is.
  const csv =
    type === "audit"
      ? await buildAuditCsv(
          {
            from: sp.get("from") ?? undefined,
            to: sp.get("to") ?? undefined,
            actorId: sp.get("actorId") ?? undefined,
            action: sp.get("action") ?? undefined,
            targetType: sp.get("targetType") ?? undefined,
            targetId: sp.get("targetId") ?? undefined,
          },
          sp.get("order") === "desc" ? "desc" : "asc",
        )
      : await buildExportCsv(type);
  if (csv == null) {
    return new NextResponse("Unknown report type", { status: 404 });
  }
  const stamp = new Date().toISOString().slice(0, 10);
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="gnomestakes-${type}-${stamp}.csv"`,
    },
  });
}
