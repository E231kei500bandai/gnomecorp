import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { isSiteAdmin } from "@/lib/rbac";
import type { Tx } from "@/lib/ledger";
import type { PublicationRole, MemberStatus, Role } from "@/generated/prisma/enums";

/**
 * Publication-level authorization.
 *
 * A publication has a FOUNDER (`Publication.ownerId`) plus optional collaborators
 * (`PublicationMember` rows): CO_OWNER (full powers) and AUTHOR (writes posts,
 * approval-gated, edits only their own). The site `Role` (USER|ADMIN) is separate:
 * an ADMIN can READ anything (moderation) but is NOT a publication manager here and
 * is never a revenue participant. Site-wide moderation lives in the /admin console.
 *
 * `getPublicationRole` resolves a viewer's effective role from the DB; the rest are
 * PURE predicates over a `PubRoleContext` so pages compute capability booleans once
 * (server-side) and hand them to client components, and so they're unit-testable.
 */

export interface PubRoleContext {
  userId: string | null;
  /** Effective publication role: OWNER (founder), CO_OWNER, AUTHOR, or null. */
  role: PublicationRole | null;
  isFounder: boolean; // userId === publication.ownerId
  isCoOwner: boolean; // ACTIVE CO_OWNER member
  isAuthor: boolean; // ACTIVE AUTHOR member
  isAdmin: boolean; // site ADMIN
  /** PublicationMember.id when the viewer is an ACTIVE collaborator (null for founder / non-members). */
  memberId: string | null;
}

export const NO_ROLE: PubRoleContext = {
  userId: null,
  role: null,
  isFounder: false,
  isCoOwner: false,
  isAuthor: false,
  isAdmin: false,
  memberId: null,
};

/** Pure role resolution from already-loaded data (use on pages that loaded `ownerId`). */
export function resolveRoleFrom(args: {
  userId: string | null;
  ownerId: string;
  siteRole?: Role | null;
  member?: { id: string; role: PublicationRole; status: MemberStatus } | null;
}): PubRoleContext {
  const { userId, ownerId, siteRole, member } = args;
  if (!userId) return NO_ROLE;
  const isAdmin = isSiteAdmin(siteRole);
  if (userId === ownerId) {
    return { userId, role: "OWNER", isFounder: true, isCoOwner: false, isAuthor: false, isAdmin, memberId: null };
  }
  const active = member && member.status === "ACTIVE" ? member : null;
  const role = active ? active.role : null;
  return {
    userId,
    role,
    isFounder: false,
    isCoOwner: role === "CO_OWNER",
    isAuthor: role === "AUTHOR",
    isAdmin,
    memberId: active ? active.id : null,
  };
}

/** Resolve a viewer's effective role on a publication (one indexed lookup). */
export async function getPublicationRole(
  userId: string | null,
  publicationId: string,
  siteRole?: Role | null,
  tx: Tx | typeof prisma = prisma,
): Promise<PubRoleContext> {
  if (!userId) return NO_ROLE;
  const pub = await tx.publication.findUnique({ where: { id: publicationId }, select: { ownerId: true } });
  if (!pub) return { ...NO_ROLE, userId, isAdmin: isSiteAdmin(siteRole) };
  const member =
    userId === pub.ownerId
      ? null
      : await tx.publicationMember.findUnique({
          where: { publicationId_userId: { publicationId, userId } },
          select: { id: true, role: true, status: true },
        });
  return resolveRoleFrom({ userId, ownerId: pub.ownerId, siteRole, member });
}

// --- Pure capability predicates ---

/** Manage the publication itself: settings, tiers, passes, monetization, pause/archive, unpublish. */
export function canManagePublication(ctx: PubRoleContext): boolean {
  return ctx.isFounder || ctx.isCoOwner;
}

/** Add/remove members and set revenue splits. (Co-owners have full powers; admins are not participants.) */
export function canManageMembers(ctx: PubRoleContext): boolean {
  return ctx.isFounder || ctx.isCoOwner;
}

/** Write posts under the publication (founder/co-owner/author). */
export function canWritePosts(ctx: PubRoleContext): boolean {
  return ctx.isFounder || ctx.isCoOwner || ctx.isAuthor;
}

/** Publish a post without review. Authors must submit for review instead. */
export function canPublishDirectly(ctx: PubRoleContext): boolean {
  return ctx.isFounder || ctx.isCoOwner;
}

/** Approve or send back author submissions. */
export function canApprovePosts(ctx: PubRoleContext): boolean {
  return ctx.isFounder || ctx.isCoOwner;
}

/** Edit/delete a specific post: founder/co-owner → any; author → only their own. */
export function canEditPost(post: { authorId: string }, ctx: PubRoleContext): boolean {
  if (ctx.isFounder || ctx.isCoOwner) return true;
  if (ctx.isAuthor && ctx.userId) return post.authorId === ctx.userId;
  return false;
}

/** See a not-yet-public (draft / pending-review) post: edit rights, plus site admins (moderation). */
export function canSeeUnpublished(post: { authorId: string }, ctx: PubRoleContext): boolean {
  return ctx.isAdmin || canEditPost(post, ctx);
}

/** Full read of paid posts (paywall bypass): founder, co-owner, or site admin. */
export function canReadAll(ctx: PubRoleContext): boolean {
  return ctx.isFounder || ctx.isCoOwner || ctx.isAdmin;
}

/** Founder-only sensitive actions: delete/transfer the publication, remove/demote the founder. */
export function isFounderOnly(ctx: PubRoleContext): boolean {
  return ctx.isFounder;
}
