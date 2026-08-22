import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { authenticateApiKey } from "@/lib/campaign-api";
import { money, toMoneyString } from "@/lib/money";

export const dynamic = "force-dynamic";

/** The key's campaign: status, totals, and reward tiers. */
export async function GET(req: Request) {
  const auth = await authenticateApiKey(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  // backerCount matches the manage page and /api/v1/backers (distinct
  // non-refunded contributors), NOT the public page's denormalized counter.
  const [c, contributionCount, backerGroups] = await Promise.all([
    prisma.campaign.findUnique({
      where: { id: auth.ctx.campaign.id },
      select: {
        id: true,
        slug: true,
        title: true,
        status: true,
        goalAmount: true,
        deadline: true,
        raisedGross: true,
        raisedNet: true,
        createdAt: true,
        rewardTiers: {
          orderBy: [{ minAmount: "asc" }, { sortOrder: "asc" }],
          select: { id: true, title: true, description: true, minAmount: true, limit: true, claimed: true },
        },
      },
    }),
    prisma.contribution.count({ where: { campaignId: auth.ctx.campaign.id, refundedAt: null } }),
    prisma.contribution.groupBy({
      by: ["contributorId"],
      where: { campaignId: auth.ctx.campaign.id, refundedAt: null },
    }),
  ]);
  if (!c) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });

  return NextResponse.json({
    id: c.id,
    slug: c.slug,
    title: c.title,
    status: c.status,
    goalAmount: c.goalAmount ? toMoneyString(money(c.goalAmount.toString())) : null,
    deadline: c.deadline?.toISOString() ?? null,
    raisedGross: toMoneyString(money(c.raisedGross.toString())),
    raisedNet: toMoneyString(money(c.raisedNet.toString())),
    backerCount: backerGroups.length,
    contributionCount,
    createdAt: c.createdAt.toISOString(),
    rewardTiers: c.rewardTiers.map((t) => ({
      id: t.id,
      title: t.title,
      description: t.description,
      minAmount: toMoneyString(money(t.minAmount.toString())),
      limit: t.limit,
      claimed: t.claimed,
      soldOut: t.limit != null && t.claimed >= t.limit,
    })),
  });
}
