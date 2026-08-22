import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import {
  API_DEFAULT_PAGE,
  apiContributionSelect,
  authenticateApiKey,
  clampLimit,
  resolveBackerIdentity,
  serializeContribution,
} from "@/lib/campaign-api";

export const dynamic = "force-dynamic";

function parseBool(raw: string | null): boolean | null | undefined {
  if (raw == null) return undefined; // filter absent
  if (raw === "true") return true;
  if (raw === "false") return false;
  return null; // malformed
}

/** Raw contribution list, keyset-paginated (id asc). Optional filters:
 *  mc_uuid / discord_id (one backer), reward_tier_id, fulfilled, refunded. */
export async function GET(req: NextRequest) {
  const auth = await authenticateApiKey(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const sp = req.nextUrl.searchParams;
  const fulfilled = parseBool(sp.get("fulfilled"));
  const refunded = parseBool(sp.get("refunded"));
  if (fulfilled === null || refunded === null) {
    return NextResponse.json({ error: "BAD_REQUEST", message: "fulfilled/refunded must be true or false" }, { status: 400 });
  }

  let contributorId: string | undefined;
  const mcUuid = sp.get("mc_uuid");
  const discordId = sp.get("discord_id");
  if (mcUuid != null || discordId != null) {
    const resolved = await resolveBackerIdentity(mcUuid, discordId);
    if (resolved.kind === "invalid" || resolved.kind === "none") {
      return NextResponse.json({ error: "BAD_REQUEST", message: "pass at most one of mc_uuid or discord_id" }, { status: 400 });
    }
    if (resolved.kind === "notFound") return NextResponse.json({ items: [], nextCursor: null });
    contributorId = resolved.userId;
  }

  const take = clampLimit(Number(sp.get("limit") ?? API_DEFAULT_PAGE));
  const cursor = sp.get("cursor");
  const rewardTierId = sp.get("reward_tier_id");
  const rows = await prisma.contribution.findMany({
    take: take + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    orderBy: { id: "asc" },
    where: {
      campaignId: auth.ctx.campaign.id,
      ...(contributorId ? { contributorId } : {}),
      ...(rewardTierId ? { rewardTierId } : {}),
      ...(fulfilled === undefined ? {} : { fulfilledAt: fulfilled ? { not: null } : null }),
      ...(refunded === undefined ? {} : { refundedAt: refunded ? { not: null } : null }),
    },
    select: apiContributionSelect,
  });
  const hasMore = rows.length > take;
  const page = hasMore ? rows.slice(0, take) : rows;
  return NextResponse.json({
    items: page.map((ct) => serializeContribution(ct, { includeBacker: true })),
    nextCursor: hasMore && page.length > 0 ? page[page.length - 1].id : null,
  });
}
