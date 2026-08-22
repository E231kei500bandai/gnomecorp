import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { money, toMoneyString } from "@/lib/money";
import { isSiteAdmin } from "@/lib/rbac";
import type { Prisma } from "@/generated/prisma/client";
import type { Role } from "@/generated/prisma/enums";

/**
 * The unified entitlement / paywall engine.
 *
 * A paid post is readable if the viewer holds ANY valid entitlement: an active
 * (or in-grace) subscription, an unexpired pass, or a one-off unlock for that
 * post, or is the publication owner or a site admin. Free published posts are
 * always readable. This is the single source of truth the post page and
 * publication page both call.
 */

export type Viewer = { id: string; role: string } | null;

/** Minimal post shape the access check needs. */
export interface AccessPost {
  id: string;
  visibility: "FREE" | "PAID" | "TIER" | string;
  minTierLevel: number | null;
  status: "DRAFT" | "PUBLISHED" | string;
  unlockPrice: Prisma.Decimal | null;
  freeAfter: Date | null; // timed early access: once now >= freeAfter, a paid post is free for everyone
}

/** Minimal publication shape the access check needs. */
export interface AccessPublication {
  id: string;
  ownerId: string;
  subscriptionsEnabled: boolean;
  passesEnabled: boolean;
  perPostEnabled: boolean;
}

/** A viewer's standing relationship to one publication (resolved once, reused per post). */
export interface ViewerEntitlement {
  viewerId: string | null;
  isOwner: boolean;
  isAdmin: boolean;
  /** Tier level of a currently-granting subscription (ACTIVE or PAST_DUE-in-grace), else null. */
  subTierLevel: number | null;
  hasValidPass: boolean;
}

/** Whether a subscription currently grants access (paid through, or within grace). */
export function subscriptionGrants(
  sub: { status: string; currentPeriodEnd: Date },
  now: Date = new Date(),
): boolean {
  if (sub.status === "ACTIVE") return true;
  if (sub.status === "PAST_DUE") {
    const graceMs = env.subscriptionGraceDays() * 24 * 60 * 60 * 1000;
    return now.getTime() <= sub.currentPeriodEnd.getTime() + graceMs;
  }
  return false;
}

/** Resolve a viewer's standing relationship to a publication (one bundle of reads). */
export async function getViewerEntitlement(viewer: Viewer, pub: AccessPublication): Promise<ViewerEntitlement> {
  if (!viewer) {
    return { viewerId: null, isOwner: false, isAdmin: false, subTierLevel: null, hasValidPass: false };
  }
  const isOwner = viewer.id === pub.ownerId;
  const isAdmin = isSiteAdmin(viewer.role as Role);
  if (isOwner || isAdmin) {
    return { viewerId: viewer.id, isOwner, isAdmin, subTierLevel: null, hasValidPass: false };
  }

  const now = new Date();
  const [member, sub, pass] = await Promise.all([
    prisma.publicationMember.findUnique({
      where: { publicationId_userId: { publicationId: pub.id, userId: viewer.id } },
      select: { status: true },
    }),
    prisma.subscription.findUnique({
      where: { publicationId_subscriberId: { publicationId: pub.id, subscriberId: viewer.id } },
      select: { status: true, currentPeriodEnd: true, tier: { select: { level: true } } },
    }),
    prisma.pass.findFirst({
      where: { publicationId: pub.id, holderId: viewer.id, expiresAt: { gt: now } },
      select: { id: true },
    }),
  ]);

  // Active collaborators (co-owners / authors) read the whole publication, like the founder.
  if (member?.status === "ACTIVE") {
    return { viewerId: viewer.id, isOwner: true, isAdmin, subTierLevel: null, hasValidPass: false };
  }

  const subTierLevel = sub && subscriptionGrants(sub, now) ? sub.tier.level : null;
  return { viewerId: viewer.id, isOwner, isAdmin, subTierLevel, hasValidPass: !!pass };
}

/**
 * Decide if a viewer with a resolved entitlement can read a post. `unlocked` is
 * whether the viewer has a PostUnlock for THIS post (looked up by the caller,
 * batched for lists).
 */
export function canReadPost(ent: ViewerEntitlement, post: AccessPost, unlocked: boolean, now: Date = new Date()): boolean {
  if (ent.isOwner || ent.isAdmin) return true;
  if (post.status !== "PUBLISHED") return false; // drafts: owner/admin only (handled above)
  if (post.visibility === "FREE") return true;
  if (post.freeAfter && now.getTime() >= post.freeAfter.getTime()) return true; // timed early access elapsed: free for all
  if (unlocked) return true;
  if (ent.hasValidPass) return true;
  if (ent.subTierLevel != null) {
    if (post.visibility === "TIER") return ent.subTierLevel >= (post.minTierLevel ?? 0);
    return true; // PAID: any granting subscription
  }
  return false;
}

export interface PostAccess {
  canRead: boolean;
  paywalled: boolean; // true when the body is withheld behind a purchase
  reason: "free" | "owner" | "admin" | "subscription" | "pass" | "unlock" | "locked" | "draft";
  options: {
    canSubscribe: boolean;
    canBuyPass: boolean;
    unlockPrice: string | null; // per-post price if individually purchasable, else null
  };
}

/** Full single-post access decision for a viewer. */
export async function getPostAccess(viewer: Viewer, post: AccessPost, pub: AccessPublication): Promise<PostAccess> {
  const now = new Date();
  const nowFree = post.status === "PUBLISHED" && post.visibility !== "FREE" && !!post.freeAfter && now.getTime() >= post.freeAfter.getTime();
  const ent = await getViewerEntitlement(viewer, pub);

  let unlocked = false;
  if (!ent.isOwner && !ent.isAdmin && !nowFree && post.status === "PUBLISHED" && post.visibility !== "FREE" && viewer) {
    const u = await prisma.postUnlock.findUnique({
      where: { postId_userId: { postId: post.id, userId: viewer.id } },
      select: { id: true },
    });
    unlocked = !!u;
  }

  const canRead = canReadPost(ent, post, unlocked, now);
  const reason: PostAccess["reason"] = ent.isOwner
    ? "owner"
    : ent.isAdmin
      ? "admin"
      : (post.visibility === "FREE" || nowFree) && post.status === "PUBLISHED"
        ? "free"
        : post.status !== "PUBLISHED"
          ? "draft"
          : unlocked
            ? "unlock"
            : ent.hasValidPass
              ? "pass"
              : ent.subTierLevel != null
                ? "subscription"
                : "locked";

  const unlockPrice =
    pub.perPostEnabled && post.unlockPrice != null && post.visibility !== "FREE"
      ? toMoneyString(money(post.unlockPrice.toString()))
      : null;

  return {
    canRead,
    paywalled: !canRead,
    reason,
    options: {
      canSubscribe: pub.subscriptionsEnabled && post.status === "PUBLISHED",
      canBuyPass: pub.passesEnabled && post.status === "PUBLISHED",
      unlockPrice,
    },
  };
}

/** Any paid standing with a publication: a granting subscription, an unexpired
 *  pass, or an unlock of THIS post. Used for paid-readers-only commenting. */
export async function hasPaidStanding(viewerId: string | null, publicationId: string, postId: string): Promise<boolean> {
  if (!viewerId) return false;
  const now = new Date();
  const [sub, pass, unlock] = await Promise.all([
    prisma.subscription.findUnique({
      where: { publicationId_subscriberId: { publicationId, subscriberId: viewerId } },
      select: { status: true, currentPeriodEnd: true },
    }),
    prisma.pass.findFirst({ where: { publicationId, holderId: viewerId, expiresAt: { gt: now } }, select: { id: true } }),
    prisma.postUnlock.findUnique({ where: { postId_userId: { postId, userId: viewerId } }, select: { id: true } }),
  ]);
  return (sub ? subscriptionGrants(sub, now) : false) || !!pass || !!unlock;
}

/** Batch: which of these post ids has the viewer individually unlocked? */
export async function getUnlockedPostIds(viewerId: string | null, postIds: string[]): Promise<Set<string>> {
  if (!viewerId || postIds.length === 0) return new Set();
  const rows = await prisma.postUnlock.findMany({
    where: { userId: viewerId, postId: { in: postIds } },
    select: { postId: true },
  });
  return new Set(rows.map((r) => r.postId));
}
