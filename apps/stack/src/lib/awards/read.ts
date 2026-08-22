import { prisma } from "@/lib/db";
import { awardGlyph } from "@/lib/awards/catalog";
import { displayNameOf } from "@/lib/name-style";
import { isModerated } from "@/lib/moderation";

/** Read model for the awards a post has received (the post-page strip). */

export interface AwardBadge {
  key: string;
  emoji: string;
  count: number;
}

export interface AwardSender {
  emoji: string;
  senderName: string | null; // null when private and the viewer may not see it
  message: string | null;
  isPrivate: boolean;
  at: string;
}

export interface AwardSummary {
  total: number;
  badges: AwardBadge[]; // grouped by award, most given first
  recent: AwardSender[]; // newest first
}

/**
 * Live awards on a post, grouped for the strip plus a recent-senders list. A
 * private award hides the sender's name from everyone except the author and admins
 * (`canSeePrivate`). Removed awards are excluded.
 */
export async function getPostAwardSummary(postId: string, opts: { canSeePrivate: boolean }): Promise<AwardSummary> {
  const where = { postId, removedAt: null };
  const [grouped, recentRows] = await Promise.all([
    prisma.postAward.groupBy({ by: ["awardKey"], where, _count: { _all: true } }),
    prisma.postAward.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 12,
      select: {
        awardKey: true,
        message: true,
        isPrivate: true,
        createdAt: true,
        user: { select: { displayName: true, name: true, moderation: true, minecraftLink: { select: { playerName: true } } } },
      },
    }),
  ]);

  const badges = grouped
    .map((g) => ({ key: g.awardKey, emoji: awardGlyph(g.awardKey), count: g._count._all }))
    .sort((a, b) => b.count - a.count);
  const total = badges.reduce((n, b) => n + b.count, 0);

  const recent: AwardSender[] = recentRows.map((r) => ({
    emoji: awardGlyph(r.awardKey),
    // Hide the sender's name when the award is private (and the viewer may not see
    // private senders) OR when the sender is themselves moderated.
    senderName: (r.isPrivate && !opts.canSeePrivate) || isModerated(r.user.moderation) ? null : displayNameOf(r.user),
    message: r.message,
    isPrivate: r.isPrivate,
    at: r.createdAt.toISOString(),
  }));

  return { total, badges, recent };
}
