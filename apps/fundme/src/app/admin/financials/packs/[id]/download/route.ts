import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getReportPack } from "@/lib/report-packs";

/** Download a frozen report pack (its exact stored statements + content hash). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user || !can(user.role, "financials", "read")) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  const { id } = await params;
  const pack = await getReportPack(id);
  if (!pack) {
    return new NextResponse("Not found", { status: 404 });
  }
  const body = {
    id: pack.id,
    periodKey: pack.periodKey,
    kind: pack.kind,
    label: pack.label,
    periodStart: pack.periodStart?.toISOString() ?? null,
    periodEnd: pack.periodEnd?.toISOString() ?? null,
    contentHash: pack.contentHash,
    generatedAt: pack.createdAt.toISOString(),
    generatedById: pack.generatedById,
    statements: pack.statements,
  };
  return new NextResponse(JSON.stringify(body, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="gnomefundme-pack-${pack.periodKey}-${pack.id.slice(0, 8)}.json"`,
    },
  });
}
