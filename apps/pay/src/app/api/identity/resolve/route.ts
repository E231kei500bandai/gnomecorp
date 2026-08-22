import { NextResponse } from "next/server";
import { authenticateInboundSite } from "@/lib/service-inbound";
import { resolveCanonicalLink } from "@/lib/identity";

export const dynamic = "force-dynamic";

/**
 * A site asks GnomePay for the canonical Minecraft link of a Discord account,
 * e.g. when a user lands on its link page, so it can reuse a link already proven
 * on another site (no fresh micro-deposit), or detect that the user is unlinked.
 * Service-authed by the calling site's bearer token.
 *
 *   GET /api/identity/resolve?discordId=<id>
 *   -> { found, mcUuid, mcName, linkStatus, sites: [{ site, linkedOnSite }] }
 */
export async function GET(req: Request) {
  const site = authenticateInboundSite(req);
  if (!site) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  const discordId = new URL(req.url).searchParams.get("discordId");
  if (!discordId) return NextResponse.json({ error: "MISSING_DISCORD_ID" }, { status: 400 });

  return NextResponse.json(await resolveCanonicalLink(discordId));
}
