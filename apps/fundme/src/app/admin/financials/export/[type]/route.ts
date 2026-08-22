import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { buildFinancialCsv } from "@/lib/financials";
import { resolvePeriod } from "@/lib/period";

/**
 * Period-scoped financial statement exports. Gated on the `financials` area (NOT
 * the audit export route, which is not period-aware and authorizes a different
 * area). Types: balance | activity | cashflows | trialbalance | gl. The general
 * ledger (gl) is complete for the period - no row cap.
 */
export async function GET(req: Request, { params }: { params: Promise<{ type: string }> }) {
  const user = await getCurrentUser();
  if (!user || !can(user.role, "financials", "read")) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  const { type } = await params;
  const period = resolvePeriod(new URL(req.url).searchParams.get("period"));
  const csv = await buildFinancialCsv(type, period);
  if (csv == null) {
    return new NextResponse("Unknown report type", { status: 404 });
  }
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="gnomefundme-${type}-${period.key}.csv"`,
    },
  });
}
