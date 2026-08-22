import type { Prisma } from "@/generated/prisma/client";
import type { ModerationStatus, PublicationStatus } from "@/generated/prisma/enums";

/**
 * The single source of truth for content moderation visibility.
 *
 * Moderation is enforced by FILTERING READS, not by mutating child rows. A
 * suspended/banned user does not have each of their publications/posts rewritten;
 * instead every public query excludes content whose post, author, or owning
 * publication's owner is moderated. Un-suspending therefore restores everything
 * that wasn't moderated individually. The `where` fragments below are reused at
 * every public read site; the pure predicates power the page-level gates + tests.
 *
 * Publications carry their moderation in `PublicationStatus` (SUSPENDED/BANNED);
 * users and posts carry it in a `moderation` (ModerationStatus) column.
 */

type Mod = ModerationStatus | string;

// --- Prisma where fragments (woven into every public read) -------------------

/** A user (publication owner / post author) the public may see: not moderated. */
export const VISIBLE_OWNER = { moderation: "NONE" } satisfies Prisma.UserWhereInput;

/** A post that is not itself moderated and whose author is visible. Combine with
 *  the call site's own publication clause (which constrains publication.status). */
export const VISIBLE_POST = {
  moderation: "NONE",
  author: VISIBLE_OWNER,
} satisfies Prisma.PostWhereInput;

/** Publication statuses that still serve their published posts to the public. The
 *  buy surfaces go away for PAUSED/ARCHIVED, but paying readers keep their access. */
export const SERVING_PUB_STATUSES = ["ACTIVE", "PAUSED", "ARCHIVED"] as const;

/** A fully public ("live") publication: ACTIVE and owned by a visible user. */
export const LIVE_PUBLICATION = {
  status: "ACTIVE",
  owner: VISIBLE_OWNER,
} satisfies Prisma.PublicationWhereInput;

/** A publication still serving content to the public + owned by a visible user. */
export const SERVING_PUBLICATION = {
  status: { in: [...SERVING_PUB_STATUSES] },
  owner: VISIBLE_OWNER,
} satisfies Prisma.PublicationWhereInput;

// --- Pure predicates (page gates + unit tests) -------------------------------

/** Is this entity (user or post) moderated at all? (SUSPENDED or BANNED) */
export function isModerated(m: Mod): boolean {
  return m !== "NONE";
}

/** Is this user banned (the permanent tier; refused at sign-in)? */
export function isBanned(m: Mod): boolean {
  return m === "BANNED";
}

/** Is a user locked out of the whole site? (suspended or banned) Named for the
 *  enforcement intent at the layout + requireActiveUser boundary. */
export function isLockedOut(m: Mod): boolean {
  return isModerated(m);
}

/** Does this publication status still serve its posts to the public? */
export function isServingStatus(status: PublicationStatus | string): boolean {
  return status === "ACTIVE" || status === "PAUSED" || status === "ARCHIVED";
}

/** Is a publication publicly viewable (its page + posts) given its status and its
 *  owner's moderation? A moderated owner hides the whole publication. */
export function isPublicationPubliclyServable(status: PublicationStatus | string, ownerModeration: Mod): boolean {
  return isServingStatus(status) && !isModerated(ownerModeration);
}

/** Full public visibility of a single post, deriving the publication + author +
 *  post moderation cascade. Used by the post page to 404 for the public while the
 *  team + admins still see the moderated work. */
export function isPostPubliclyVisible(args: {
  postStatus: string; // PostStatus
  postModeration: Mod;
  authorModeration: Mod;
  pubStatus: PublicationStatus | string;
  ownerModeration: Mod;
}): boolean {
  return (
    args.postStatus === "PUBLISHED" &&
    !isModerated(args.postModeration) &&
    !isModerated(args.authorModeration) &&
    isPublicationPubliclyServable(args.pubStatus, args.ownerModeration)
  );
}

/** Lower-case label for a moderation state, for banners/pills ("suspended"/"banned"). */
export function moderationLabel(m: Mod): string {
  return m === "BANNED" ? "banned" : m === "SUSPENDED" ? "suspended" : "active";
}
