import { NextResponse } from "next/server";
import { checkGnomePayService } from "@/lib/gnomepay-service";
import { buildGnomePayExportPage } from "@/lib/gnomepay-export";

export const dynamic = "force-dynamic";

/**
 * Read-only identity + balance export for the GnomePay coordinator.
 *
 * Additive and OFF by default: returns 404 until GNOMEPAY_EXPORT_ENABLED=true, so
 * deploying it is inert. Service-authed via a shared bearer secret. Never mutates.
 *
 *   GET /api/gnomepay/export?cursor=<userId>&limit=<n>
 *   -> { site, items: [{ siteUserId, discordId, mcUuid, mcName, linkStatus, walletBalance, mcLinkedAt }], nextCursor }
 */
export async function GET(req: Request) {
  const gate = checkGnomePayService(req);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }

  const url = new URL(req.url);
  const cursor = url.searchParams.get("cursor");
  const limitRaw = url.searchParams.get("limit");
  const limit = limitRaw ? Number(limitRaw) : 200;

  const page = await buildGnomePayExportPage(cursor, Number.isFinite(limit) ? limit : 200);
  return NextResponse.json({ site: "FUNDME", ...page });
}
