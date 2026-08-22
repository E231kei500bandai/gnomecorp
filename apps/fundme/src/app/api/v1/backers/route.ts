import { NextResponse, type NextRequest } from "next/server";
import { API_DEFAULT_PAGE, authenticateApiKey, listBackersPage } from "@/lib/campaign-api";

export const dynamic = "force-dynamic";

/** Distinct (non-refunded) backers with totals and reward claims, keyset-paginated. */
export async function GET(req: NextRequest) {
  const auth = await authenticateApiKey(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const sp = req.nextUrl.searchParams;
  const limit = Number(sp.get("limit") ?? API_DEFAULT_PAGE);
  const cursor = sp.get("cursor");
  const page = await listBackersPage(auth.ctx.campaign.id, cursor, limit);
  return NextResponse.json(page);
}
