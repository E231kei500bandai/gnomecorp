import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { buildAuditCsv } from "../audit-data";

/** Complete (uncapped) audit CSV honoring the viewer's filters. */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user || !can(user.role, "audit", "read")) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  const sp = new URL(req.url).searchParams;
  const csv = await buildAuditCsv(
    {
      from: sp.get("from") ?? undefined,
      to: sp.get("to") ?? undefined,
      actor: sp.get("actor") ?? undefined,
      action: sp.get("action") ?? undefined,
    },
    sp.get("order") === "desc" ? "desc" : "asc",
  );
  const stamp = new Date().toISOString().slice(0, 10);
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="gnomebeacon-audit-${stamp}.csv"`,
    },
  });
}
