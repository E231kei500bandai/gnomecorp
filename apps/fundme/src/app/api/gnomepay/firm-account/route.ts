import { NextResponse } from "next/server";
import { checkGnomePayService } from "@/lib/gnomepay-service";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";

/**
 * Reports this site's firm identity so GnomePay can route the source leg of a
 * cross-site transfer into it (source firm -> this firm's account). Service-authed
 * + behind the money-ops flag (inert until enabled).
 *
 *   GET /api/gnomepay/firm-account -> { firmName, accountId }
 */
export async function GET(req: Request) {
  if ((process.env.GNOMEPAY_MONEYOPS_ENABLED ?? "").trim().toLowerCase() !== "true") {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
  const gate = checkGnomePayService(req);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  return NextResponse.json({ firmName: env.firmName(), accountId: env.firmAccountId() });
}
