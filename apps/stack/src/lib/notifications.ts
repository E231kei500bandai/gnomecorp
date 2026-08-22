import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { isModerated, isServingStatus } from "@/lib/moderation";
import type { NotificationType } from "@/generated/prisma/client";

/**
 * In-app notifications. There is no email/SMTP, so this is the only push channel.
 * Writes are BEST-EFFORT: a notification failure must never break the core action
 * (publishing, subscribing, commenting), so every write swallows its error.
 */

interface NotifyInput {
  type: NotificationType;
  title: string;
  body?: string | null;
  href?: string | null;
}

/** Create a notification for one recipient. */
export async function notify(userId: string, input: NotifyInput): Promise<void> {
  try {
    await prisma.notification.create({
      data: { userId, type: input.type, title: input.title, body: input.body ?? null, href: input.href ?? null },
    });
  } catch (e) {
    console.error("notify failed", e);
  }
}

/** Fan one notification out to many recipients (deduped, empty-safe). */
export async function notifyMany(userIds: string[], input: NotifyInput): Promise<void> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return;
  try {
    await prisma.notification.createMany({
      data: ids.map((userId) => ({ userId, type: input.type, title: input.title, body: input.body ?? null, href: input.href ?? null })),
    });
  } catch (e) {
    console.error("notifyMany failed", e);
  }
}

/** Notify a publication's followers + active subscribers about a newly published post. */
export async function notifyNewPost(opts: {
  publicationId: string;
  publicationTitle: string;
  postTitle: string;
  href: string;
  excludeUserId: string;
}): Promise<void> {
  try {
    // Don't fan out new-post notices for a moderated publication (the scheduled-
    // publish edge, mirroring announcePostPublished).
    const pub = await prisma.publication.findUnique({
      where: { id: opts.publicationId },
      select: { status: true, owner: { select: { moderation: true } } },
    });
    if (!pub || !isServingStatus(pub.status) || isModerated(pub.owner.moderation)) return;
    const [follows, subs] = await Promise.all([
      prisma.follow.findMany({ where: { publicationId: opts.publicationId }, select: { userId: true } }),
      prisma.subscription.findMany({
        where: { publicationId: opts.publicationId, status: { in: ["ACTIVE", "PAST_DUE"] } },
        select: { subscriberId: true },
      }),
    ]);
    const recipients = [...follows.map((f) => f.userId), ...subs.map((s) => s.subscriberId)].filter((id) => id !== opts.excludeUserId);
    await notifyMany(recipients, {
      type: "NEW_POST",
      title: `New in ${opts.publicationTitle}`,
      body: opts.postTitle,
      href: opts.href,
    });
  } catch (e) {
    console.error("notifyNewPost failed", e);
  }
}

/** Founder + active co-owners: the people who review posts and watch the money. */
export async function getPublicationManagerIds(publicationId: string): Promise<string[]> {
  const pub = await prisma.publication.findUnique({
    where: { id: publicationId },
    select: { ownerId: true, members: { where: { status: "ACTIVE", role: "CO_OWNER" }, select: { userId: true } } },
  });
  if (!pub) return [];
  return [pub.ownerId, ...pub.members.map((m) => m.userId)];
}

export async function getUnreadCount(userId: string): Promise<number> {
  return prisma.notification.count({ where: { userId, read: false } });
}

export interface NotificationView {
  id: string;
  type: NotificationType;
  title: string;
  body: string | null;
  href: string | null;
  read: boolean;
  createdAt: string;
}

/** One page of notifications, newest first, plus whether older ones exist.
 *  `types` filters to a group (NEW_POST fan-out otherwise drowns the
 *  transactional notices). */
export async function getNotifications(
  userId: string,
  take = 30,
  page = 1,
  types?: NotificationType[],
): Promise<{ rows: NotificationView[]; hasMore: boolean }> {
  const skip = (Math.max(1, page) - 1) * take;
  const rows = await prisma.notification.findMany({
    where: { userId, ...(types && types.length > 0 ? { type: { in: types } } : {}) },
    orderBy: { createdAt: "desc" },
    skip,
    take: take + 1, // one extra row = an "Older" page exists
  });
  return {
    rows: rows.slice(0, take).map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      body: n.body,
      href: n.href,
      read: n.read,
      createdAt: n.createdAt.toISOString(),
    })),
    hasMore: rows.length > take,
  };
}

/** Mark just these notifications read (the ones actually shown to the user). */
export async function markRead(userId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await prisma.notification.updateMany({ where: { userId, id: { in: ids }, read: false }, data: { read: true } });
}
