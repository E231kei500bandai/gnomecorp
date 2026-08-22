import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getReportPack } from "@/lib/report-packs";
import { buildStatementsPdf, type StatementEntity } from "@/lib/pdf/statements";
import type { FinancialReport } from "@/lib/financials";

/** Formal financial-statement PDF rendered from a frozen report pack. */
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
  const content = pack.statements as unknown as { entity: StatementEntity; report: FinancialReport };
  const asOf = pack.periodEnd ? new Date(pack.periodEnd.getTime() - 86_400_000) : pack.createdAt;
  const bytes = await buildStatementsPdf(content.report, content.entity, asOf);
  return new NextResponse(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="gnomefundme-statements-${pack.periodKey}-${pack.id.slice(0, 8)}.pdf"`,
    },
  });
}
