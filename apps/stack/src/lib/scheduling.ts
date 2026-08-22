import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { notifyNewPost } from "@/lib/notifications";
import { announcePostPublished } from "@/lib/discord";
import { awardXp } from "@/lib/purchases";
import { AUTHOR_XP } from "@/lib/xp";

/** Publish any SCHEDULED posts whose time has arrived. Idempotent + best-effort per post. */
export async function tickScheduledPosts(): Promise<{ published: number }> {
  const now = new Date();
  const due = await prisma.post.findMany({
    where: { status: "SCHEDULED", scheduledFor: { lte: now } },
    take: 50,
    select: {
      id: true,
      slug: true,
      title: true,
      authorId: true,
      publicationId: true,
      scheduledFor: true,
      publication: { select: { slug: true, title: true } },
    },
  });

  let published = 0;
  for (const p of due) {
    try {
      const didPublish = await prisma.$transaction(async (tx) => {
        // Conditional update keeps two overlapping ticks from double-publishing.
        const res = await tx.post.updateMany({
          where: { id: p.id, status: "SCHEDULED" },
          // previewToken retires at publish (see editPostAction).
          data: { status: "PUBLISHED", publishedAt: p.scheduledFor ?? now, previewToken: null },
        });
        if (res.count === 0) return false;
        await tx.publication.update({ where: { id: p.publicationId }, data: { postCount: { increment: 1 } } });
        await awardXp(tx, p.authorId, AUTHOR_XP.publishPost);
        return true;
      });
      if (didPublish) {
        await notifyNewPost({
          publicationId: p.publicationId,
          publicationTitle: p.publication.title,
          postTitle: p.title,
          href: `/p/${p.publication.slug}/${p.slug}`,
          excludeUserId: p.authorId,
        });
        await announcePostPublished(p.id);
        published++;
      }
    } catch (e) {
      console.error("scheduled publish failed", p.id, e);
    }
  }
  return { published };
}
