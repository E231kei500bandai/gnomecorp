import { NextResponse, type NextRequest } from "next/server";
import { authenticateApiKey, lookupBacker, resolveBackerIdentity } from "@/lib/campaign-api";

export const dynamic = "force-dynamic";

/** Recognize one backer by exactly one of ?mc_uuid= / ?discord_id=. Unknown
 *  identity and known-user-but-never-backed are the same 404 on purpose. */
export async function GET(req: NextRequest) {
  const auth = await authenticateApiKey(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const sp = req.nextUrl.searchParams;
  const resolved = await resolveBackerIdentity(sp.get("mc_uuid"), sp.get("discord_id"));
  if (resolved.kind === "none" || resolved.kind === "invalid") {
    return NextResponse.json({ error: "BAD_REQUEST", message: "pass exactly one of mc_uuid or discord_id" }, { status: 400 });
  }
  if (resolved.kind === "notFound") return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });

  const result = await lookupBacker(auth.ctx.campaign.id, resolved.userId);
  if (!result) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  return NextResponse.json(result);
}
