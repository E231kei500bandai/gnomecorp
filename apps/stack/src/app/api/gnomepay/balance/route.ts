import { NextResponse } from "next/server";
import { checkGnomePayService } from "@/lib/gnomepay-service";
import { prisma } from "@/lib/db";
import { toMoneyString } from "@/lib/money";

export const dynamic = "force-dynamic";

/**
 * Live wallet balance for a single user, for GnomePay's live-on-read unified
 * view. Service-authed + behind GNOMEPAY_EXPORT_ENABLED (inert until enabled).
 * Read-only: reads the current ledger balance, never mutates.
 *
 *   GET /api/gnomepay/balance?siteUserId=<id> -> { siteUserId, balance }
 */
export async function GET(req: Request) {
  const gate = checkGnomePayService(req);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }

  const siteUserId = new URL(req.url).searchParams.get("siteUserId");
  if (!siteUserId) {
    return NextResponse.json({ error: "siteUserId required" }, { status: 400 });
  }

  const acct = await prisma.ledgerAccount.findUnique({
    where: { userId: siteUserId },
    select: { balance: true },
  });
  return NextResponse.json({ siteUserId, balance: toMoneyString(acct?.balance?.toString() ?? "0") });
}
