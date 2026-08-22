"use server";

import { revalidatePath } from "next/cache";
import { requireActiveUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { awardXp } from "@/lib/purchases";
import { AUTHOR_XP } from "@/lib/xp";

export interface SubscriptionActionState {
  error?: string;
  ok?: boolean;
  message?: string;
}

/** Turn off auto-renew. Access continues until the current period ends, then the worker expires it. */
export async function cancelSubscriptionAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const subscriptionId = String(formData.get("subscriptionId") ?? "");
  const sub = await prisma.subscription.findUnique({ where: { id: subscriptionId }, select: { subscriberId: true, status: true, publication: { select: { slug: true } } } });
  if (!sub || sub.subscriberId !== user.id) return;
  if (sub.status === "ACTIVE" || sub.status === "PAST_DUE") {
    await prisma.subscription.update({ where: { id: subscriptionId }, data: { autoRenew: false, canceledAt: new Date() } });
    await audit({ actorType: "USER", actorId: user.id, action: "subscription.canceled", targetType: "subscription", targetId: subscriptionId });
  }
  revalidatePath("/library");
  revalidatePath(`/p/${sub.publication.slug}`);
}

/** Re-enable auto-renew on a still-active subscription. */
export async function resumeSubscriptionAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const subscriptionId = String(formData.get("subscriptionId") ?? "");
  const sub = await prisma.subscription.findUnique({ where: { id: subscriptionId }, select: { subscriberId: true, status: true, publication: { select: { slug: true } } } });
  if (!sub || sub.subscriberId !== user.id) return;
  if (sub.status === "ACTIVE" || sub.status === "PAST_DUE") {
    await prisma.subscription.update({ where: { id: subscriptionId }, data: { autoRenew: true, canceledAt: null } });
    await audit({ actorType: "USER", actorId: user.id, action: "subscription.resumed", targetType: "subscription", targetId: subscriptionId });
  }
  revalidatePath("/library");
  revalidatePath(`/p/${sub.publication.slug}`);
}

/** Follow a publication for free (adds its posts to your inbox). */
export async function followAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const publicationId = String(formData.get("publicationId") ?? "");
  const slug = String(formData.get("slug") ?? "");
  const existing = await prisma.follow.findUnique({ where: { publicationId_userId: { publicationId, userId: user.id } }, select: { id: true } });
  if (existing) {
    if (slug) revalidatePath(`/p/${slug}`);
    return;
  }
  await prisma.$transaction(async (tx) => {
    await tx.follow.create({ data: { publicationId, userId: user.id } });
    const pub = await tx.publication.update({ where: { id: publicationId }, data: { followerCount: { increment: 1 } }, select: { ownerId: true } });
    // Author XP for a new follower (never for following your own publication).
    if (pub.ownerId !== user.id) await awardXp(tx, pub.ownerId, AUTHOR_XP.followerGained);
  });
  if (slug) revalidatePath(`/p/${slug}`);
}

/** Unfollow a publication. */
export async function unfollowAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const publicationId = String(formData.get("publicationId") ?? "");
  const slug = String(formData.get("slug") ?? "");
  const existing = await prisma.follow.findUnique({ where: { publicationId_userId: { publicationId, userId: user.id } }, select: { id: true } });
  if (!existing) return;
  await prisma.follow.delete({ where: { id: existing.id } });
  await prisma.publication.updateMany({ where: { id: publicationId, followerCount: { gt: 0 } }, data: { followerCount: { decrement: 1 } } });
  if (slug) revalidatePath(`/p/${slug}`);
}
