import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { VISIBLE_OWNER, SERVING_PUB_STATUSES } from "@/lib/moderation";
import type { Prisma } from "@/generated/prisma/client";

/**
 * Read models for the reader hub (/library): the lists a reader builds by
 * following, saving, reading, and liking. Money-backed entitlements
 * (subscriptions/passes/unlocks) live in src/lib/subscriptions.ts.
 */

export interface FollowedPublication {
  publicationId: string;
  slug: string;
  title: string;
  logoUrl: string | null;
  status: string;
  followedAt: string;
}

/** Publications the reader follows (the inbox's source), newest follow first.
 *  Suspended/banned publications (and those with a moderated owner) drop off the list. */
export async function getMyFollowing(userId: string): Promise<FollowedPublication[]> {
  const rows = await prisma.follow.findMany({
    where: { userId, publication: { status: { in: [...SERVING_PUB_STATUSES] }, owner: VISIBLE_OWNER } },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: {
      createdAt: true,
      publication: { select: { id: true, slug: true, title: true, logoUrl: true, status: true } },
    },
  });
  return rows.map((r) => ({
    publicationId: r.publication.id,
    slug: r.publication.slug,
    title: r.publication.title,
    logoUrl: r.publication.logoUrl,
    status: r.publication.status,
    followedAt: r.createdAt.toISOString(),
  }));
}

export interface ReaderPostRow {
  postId: string;
  pubSlug: string;
  postSlug: string;
  publicationTitle: string;
  title: string;
  at: string; // when saved / first read / liked
}

const readerPostSelect = {
  createdAt: true,
  post: {
    select: {
      id: true,
      slug: true,
      title: true,
      status: true,
      publication: { select: { slug: true, title: true, status: true } },
    },
  },
} as const;

type ReaderRow = {
  createdAt: Date;
  post: {
    id: string;
    slug: string;
    title: string;
    status: string;
    publication: { slug: string; title: string; status: string };
  };
};

/** Only posts that are still publicly served (mirrors the post page's gate).
 *  Filtering in SQL keeps the lists full: a post-fetch filter would silently
 *  under-fill when many newest rows died at once (e.g. a pub suspension). */
const servedPostWhere: Prisma.PostWhereInput = {
  status: "PUBLISHED",
  moderation: "NONE",
  author: VISIBLE_OWNER,
  publication: { status: { in: [...SERVING_PUB_STATUSES] }, owner: VISIBLE_OWNER },
};

function toReaderRows(rows: ReaderRow[]): ReaderPostRow[] {
  return rows.map((r) => ({
    postId: r.post.id,
    pubSlug: r.post.publication.slug,
    postSlug: r.post.slug,
    publicationTitle: r.post.publication.title,
    title: r.post.title,
    at: r.createdAt.toISOString(),
  }));
}

/** Saved posts (bookmarks), newest first. */
export async function getMySaved(userId: string, take = 30): Promise<ReaderPostRow[]> {
  const rows = await prisma.bookmark.findMany({
    where: { userId, post: servedPostWhere },
    orderBy: { createdAt: "desc" },
    take,
    select: readerPostSelect,
  });
  return toReaderRows(rows);
}

/** Reading history: posts the reader has opened (first read wins), newest first. */
export async function getMyHistory(userId: string, take = 15): Promise<ReaderPostRow[]> {
  const rows = await prisma.postView.findMany({
    where: { userId, post: servedPostWhere },
    orderBy: { createdAt: "desc" },
    take,
    select: readerPostSelect,
  });
  return toReaderRows(rows);
}

/** Posts the reader liked, newest first. (value: 1 excludes dislikes.) */
export async function getMyLiked(userId: string, take = 15): Promise<ReaderPostRow[]> {
  const rows = await prisma.postLike.findMany({
    where: { userId, value: 1, post: servedPostWhere },
    orderBy: { createdAt: "desc" },
    take,
    select: readerPostSelect,
  });
  return toReaderRows(rows);
}

/** Which of these posts has the reader already opened? (inbox read-dimming) */
export async function getReadPostIds(userId: string, postIds: string[]): Promise<Set<string>> {
  if (postIds.length === 0) return new Set();
  const rows = await prisma.postView.findMany({
    where: { userId, postId: { in: postIds } },
    select: { postId: true },
  });
  return new Set(rows.map((r) => r.postId));
}

/** Has the reader bookmarked this post? */
export async function isBookmarked(userId: string | null, postId: string): Promise<boolean> {
  if (!userId) return false;
  const row = await prisma.bookmark.findUnique({
    where: { postId_userId: { postId, userId } },
    select: { id: true },
  });
  return !!row;
}
