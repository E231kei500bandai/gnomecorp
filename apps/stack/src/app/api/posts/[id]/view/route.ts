import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { awardXp } from "@/lib/purchases";
import { viewMilestoneXp } from "@/lib/xp";
import { isPostPubliclyVisible } from "@/lib/moderation";

/** Count a view for a published post. Fired once per page mount by the client
 *  (src/components/view-tracker.tsx) so prefetches don't inflate the count.
 *  The publication owner's own views aren't counted, and an IP can only add
 *  one view per post per hour: viewCount feeds trending and the leaderboard,
 *  so an unauthenticated curl loop must not be able to rank a post. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const post = await prisma.post.findUnique({
    where: { id },
    select: {
      status: true,
      moderation: true,
      authorId: true,
      author: { select: { moderation: true } },
      publication: { select: { ownerId: true, status: true, owner: { select: { moderation: true } } } },
    },
  });
  // Don't accrue views (or the leaderboard/trending signal + milestone XP they feed)
  // on content hidden from the public - whether the post itself, its author, or its
  // publication owner is moderated. Even a team member opening it shouldn't inflate
  // hidden content's stats.
  if (
    !post ||
    !isPostPubliclyVisible({
      postStatus: post.status,
      postModeration: post.moderation,
      authorModeration: post.author.moderation,
      pubStatus: post.publication.status,
      ownerModeration: post.publication.owner.moderation,
    })
  ) {
    return NextResponse.json({ ok: false });
  }

  const session = await auth();
  const viewerId = (session?.user as { id?: string } | undefined)?.id;
  if (viewerId && viewerId === post.publication.ownerId) return NextResponse.json({ ok: true, skipped: true });

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const counted = rateLimit(`view:${ip}:${id}`, 1, 60 * 60 * 1000).ok;
  if (counted) {
    const updated = await prisma.post
      .update({ where: { id }, data: { viewCount: { increment: 1 } }, select: { viewCount: true } })
      .catch(() => null);
    // A post crossing a lifetime view milestone earns its author a one-time XP bump.
    const milestoneXp = updated ? viewMilestoneXp(updated.viewCount) : 0;
    if (milestoneXp > 0) await awardXp(prisma, post.authorId, milestoneXp).catch(() => {});
    // Time-windowed analytics: bump today's per-post bucket on the SAME counted
    // condition as viewCount, so the bucket series reconciles with the lifetime
    // counter going forward (see src/lib/analytics.ts). The composite-PK upsert
    // is an atomic INSERT ... ON CONFLICT, so concurrent first-views of a day
    // can't lose an increment.
    const day = new Date();
    day.setUTCHours(0, 0, 0, 0);
    await prisma.postViewDaily
      .upsert({ where: { postId_day: { postId: id, day } }, create: { postId: id, day, count: 1 }, update: { count: { increment: 1 } } })
      .catch(() => {});
  }
  if (viewerId) {
    // Record a distinct reader (idempotent via the postId+userId unique key) for unique-read stats.
    await prisma.postView
      .upsert({ where: { postId_userId: { postId: id, userId: viewerId } }, create: { postId: id, userId: viewerId }, update: {} })
      .catch(() => {});
  }
  return NextResponse.json({ ok: true, ...(counted ? {} : { skipped: true }) });
}
