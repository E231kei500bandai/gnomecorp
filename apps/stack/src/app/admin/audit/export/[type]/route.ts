import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { buildExportCsv } from "@/lib/reports";

export async function GET(_req: Request, { params }: { params: Promise<{ type: string }> }) {
  const user = await getCurrentUser();
  if (!user || !can(user.role, "audit", "read")) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  const { type } = await params;
  const csv = await buildExportCsv(type);
  if (csv == null) {
    return new NextResponse("Unknown report type", { status: 404 });
  }
  const stamp = new Date().toISOString().slice(0, 10);
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="gnomestack-${type}-${stamp}.csv"`,
    },
  });
}
