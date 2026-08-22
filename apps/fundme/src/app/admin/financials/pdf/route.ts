import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getFinancialReport } from "@/lib/financials";
import { resolvePeriod } from "@/lib/period";
import { env } from "@/lib/env";
import { buildStatementsPdf } from "@/lib/pdf/statements";

/** Formal financial-statement PDF for a period (the filing document). */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user || !can(user.role, "financials", "read")) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  const period = resolvePeriod(new URL(req.url).searchParams.get("period"));
  const report = await getFinancialReport(period);
  const entity = {
    legalName: env.orgLegalName(),
    taxId: env.orgTaxId(),
    address: env.orgAddress(),
    jurisdiction: env.orgJurisdiction(),
    treasuryAccountId: env.firmAccountId(),
  };
  const asOf = period.end ? new Date(period.end.getTime() - 86_400_000) : new Date();
  const bytes = await buildStatementsPdf(report, entity, asOf);
  return new NextResponse(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="gnomefundme-financial-statements-${period.key}.pdf"`,
    },
  });
}
