import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authenticateApiKey } from "@/lib/campaign-api";

export const dynamic = "force-dynamic";

/** Mark a reward-claiming contribution delivered / not delivered. Body:
 *  {"delivered": true|false}. Same guards as the manage-page toggle, plus an
 *  explicit refusal for refunded gifts (the UI never offers those). */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await authenticateApiKey(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const delivered = body?.delivered;
  if (typeof delivered !== "boolean") {
    return NextResponse.json({ error: "BAD_REQUEST", message: "body must be {\"delivered\": true|false}" }, { status: 400 });
  }

  const { id } = await ctx.params;
  const ct = await prisma.contribution.findUnique({
    where: { id },
    select: { campaignId: true, rewardTierId: true, refundedAt: true, fulfilledAt: true },
  });
  // Same not-found for missing and not-this-campaign: no cross-campaign oracle.
  if (!ct || ct.campaignId !== auth.ctx.campaign.id) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
  if (!ct.rewardTierId) return NextResponse.json({ error: "NO_REWARD_CLAIMED" }, { status: 422 });
  if (ct.refundedAt) return NextResponse.json({ error: "CONTRIBUTION_REFUNDED" }, { status: 422 });

  const fulfilledAt = delivered ? new Date() : null;
  await prisma.contribution.update({ where: { id }, data: { fulfilledAt } });
  await audit({
    actorType: "USER",
    actorId: auth.ctx.campaign.ownerId,
    action: delivered ? "campaign.reward_delivered" : "campaign.reward_undelivered",
    targetType: "contribution",
    targetId: id,
    data: { via: "api", tokenId: auth.ctx.tokenId },
  });
  revalidatePath(`/dashboard/c/${auth.ctx.campaign.slug}`);
  return NextResponse.json({ id, delivered, deliveredAt: fulfilledAt?.toISOString() ?? null });
}
