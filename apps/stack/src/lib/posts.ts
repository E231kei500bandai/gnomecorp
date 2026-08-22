import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { money, toMoneyString } from "@/lib/money";
import { NameCosmetics, toCosmetics, userCosmeticSelect, displayNameOf } from "@/lib/name-style";
import { VISIBLE_OWNER } from "@/lib/moderation";
import { CANDIDATE_CAP, TRENDING_WINDOW_MS, rankByHotness } from "@/lib/hotness";
import type { Prisma } from "@/generated/prisma/client";

/**
 * Read helpers + view models for posts. Write paths live in
 * src/lib/actions/posts.ts; the paywall decision lives in src/lib/access.ts.
 */

/** URL-safe slug base from a title (uniqueness within a publication ensured by the action). */
export function slugifyPost(title: string): string {
  const base = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
  return base || "post";
}

/** Map the submit-button action + the viewer's publishing right to a post's target status. */
export function resolvePostTargetStatus(action: string, canPublish: boolean): "DRAFT" | "PENDING_REVIEW" | "PUBLISHED" {
  if (action !== "publish") return "DRAFT";
  return canPublish ? "PUBLISHED" : "PENDING_REVIEW";
}

const authorSelect = {
  id: true,
  handle: true,
  displayName: true,
  name: true,
  ...userCosmeticSelect,
  minecraftLink: { select: { playerName: true, uuid: true } },
} satisfies Prisma.UserSelect;

/**
 * The full record powering the single post page: the post (raw Decimals retained
 * so src/lib/access.ts can decide the paywall), its publication (with active
 * monetization options for the paywall CTA), and the author's display info.
 * Returns null if the publication or post slug doesn't exist.
 */
export async function getPostRecord(pubSlug: string, postSlug: string) {
  const pub = await prisma.publication.findUnique({
    where: { slug: pubSlug },
    select: {
      id: true,
      slug: true,
      title: true,
      description: true,
      logoUrl: true,
      ownerId: true,
      status: true,
      aiFlaggedAt: true,
      moderationReason: true,
      subscriptionsEnabled: true,
      passesEnabled: true,
      perPostEnabled: true,
      paidCommentsOnly: true,
      owner: { select: { ...authorSelect, moderation: true } },
      tiers: {
        where: { active: true },
        orderBy: [{ level: "asc" }, { sortOrder: "asc" }],
        select: { id: true, name: true, description: true, monthlyPrice: true, weeklyPrice: true, benefits: true, level: true },
      },
      passOptions: { where: { active: true }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, durationDays: true, price: true } },
    },
  });
  if (!pub) return null;

  const post = await prisma.post.findUnique({
    where: { publicationId_slug: { publicationId: pub.id, slug: postSlug } },
    select: {
      id: true,
      slug: true,
      title: true,
      subtitle: true,
      body: true,
      coverImageUrl: true,
      coverPos: true,
      visibility: true,
      minTierLevel: true,
      unlockPrice: true,
      freeAfter: true,
      status: true,
      publishedAt: true,
      likeCount: true,
      dislikeCount: true,
      commentCount: true,
      aiFlaggedAt: true,
      featuredAt: true,
      moderation: true,
      moderationReason: true,
      createdAt: true,
      tags: true,
      authorId: true,
      previewToken: true,
      author: { select: { ...authorSelect, moderation: true } },
    },
  });
  if (!post) return null;

  return { pub, post };
}

export interface FeedItem {
  postId: string;
  publicationId: string;
  pubSlug: string;
  postSlug: string;
  publicationTitle: string;
  publicationLogoUrl: string | null;
  publicationCoverImageUrl: string | null; // the publication's cover, used on cards when a post has no cover of its own
  title: string;
  subtitle: string | null;
  coverImageUrl: string | null;
  visibility: string;
  publishedAt: string;
  authorName: string;
  aiFlagged: boolean; // this post, or its publication, is flagged as AI slop
  likeCount: number;
  commentCount: number;
  viewCount: number;
  awardCount: number;
}

/** The one select + mapper behind every FeedItem list (feed, rails, search, browse). */
const feedPostSelect = {
  id: true,
  slug: true,
  title: true,
  subtitle: true,
  coverImageUrl: true,
  visibility: true,
  publishedAt: true,
  aiFlaggedAt: true,
  likeCount: true,
  commentCount: true,
  viewCount: true,
  awardCount: true,
  publicationId: true,
  publication: { select: { slug: true, title: true, logoUrl: true, coverImageUrl: true, aiFlaggedAt: true } },
  author: { select: authorSelect },
} satisfies Prisma.PostSelect;

type FeedPostRow = Prisma.PostGetPayload<{ select: typeof feedPostSelect }>;

function toFeedItem(p: FeedPostRow): FeedItem {
  return {
    postId: p.id,
    publicationId: p.publicationId,
    pubSlug: p.publication.slug,
    postSlug: p.slug,
    publicationTitle: p.publication.title,
    publicationLogoUrl: p.publication.logoUrl,
    publicationCoverImageUrl: p.publication.coverImageUrl,
    title: p.title,
    subtitle: p.subtitle,
    coverImageUrl: p.coverImageUrl,
    visibility: p.visibility,
    publishedAt: p.publishedAt ? p.publishedAt.toISOString() : "",
    authorName: displayNameOf(p.author),
    aiFlagged: p.aiFlaggedAt != null || p.publication.aiFlaggedAt != null,
    likeCount: p.likeCount,
    commentCount: p.commentCount,
    viewCount: p.viewCount,
    awardCount: p.awardCount,
  };
}

export interface FeedPage {
  items: FeedItem[];
  hasMore: boolean;
}

/** One page of the reader's inbox: latest published posts from publications
 *  they follow or subscribe to. Paginated so older posts stay reachable (a
 *  hard cap made anything past it literally unreachable). */
export async function getFeedPage(userId: string, page = 1, take = 30, hideAiSlop = false): Promise<FeedPage> {
  const [follows, subs] = await Promise.all([
    prisma.follow.findMany({ where: { userId }, select: { publicationId: true } }),
    prisma.subscription.findMany({ where: { subscriberId: userId, status: { in: ["ACTIVE", "PAST_DUE"] } }, select: { publicationId: true } }),
  ]);
  const pubIds = [...new Set([...follows.map((f) => f.publicationId), ...subs.map((s) => s.publicationId)])];
  if (pubIds.length === 0) return { items: [], hasMore: false };

  const rows = await prisma.post.findMany({
    where: {
      publicationId: { in: pubIds },
      status: "PUBLISHED",
      // Suspended / not-yet-approved publications (and moderated owners/authors)
      // must not keep feeding their subscribers' inboxes (mirrors the post page's
      // gate). The post + its author must also be unmoderated.
      moderation: "NONE",
      author: VISIBLE_OWNER,
      publication: { status: { in: ["ACTIVE", "PAUSED", "ARCHIVED"] }, owner: VISIBLE_OWNER, ...(hideAiSlop ? { aiFlaggedAt: null } : {}) },
      ...(hideAiSlop ? { aiFlaggedAt: null } : {}),
    },
    orderBy: { publishedAt: "desc" },
    skip: (Math.max(1, page) - 1) * take,
    take: take + 1,
    select: feedPostSelect,
  });
  return { items: rows.slice(0, take).map(toFeedItem), hasMore: rows.length > take };
}

/** The first page of the inbox (home rail + anywhere that needs a flat list). */
export async function getFeed(userId: string, take = 40, hideAiSlop = false): Promise<FeedItem[]> {
  return (await getFeedPage(userId, 1, take, hideAiSlop)).items;
}

/** Recent published posts across all ACTIVE publications, for home-page content discovery. */
export async function getRecentPosts(take = 8, hideAiSlop = false): Promise<FeedItem[]> {
  const posts = await prisma.post.findMany({
    where: { status: "PUBLISHED", moderation: "NONE", author: VISIBLE_OWNER, publication: { status: "ACTIVE", owner: VISIBLE_OWNER, ...(hideAiSlop ? { aiFlaggedAt: null } : {}) }, ...(hideAiSlop ? { aiFlaggedAt: null } : {}) },
    orderBy: { publishedAt: "desc" },
    take,
    select: feedPostSelect,
  });
  return posts.map(toFeedItem);
}

/** The standard visibility/window filter shared by every trending surface: a
 *  published, unmoderated post on a live publication, published inside the
 *  trending window. Callers add their own clauses (exclude-a-publication, browse
 *  filters) on top. */
function baseTrendingWhere(hideAiSlop: boolean): Prisma.PostWhereInput {
  return {
    status: "PUBLISHED",
    moderation: "NONE",
    author: VISIBLE_OWNER,
    publishedAt: { gte: new Date(Date.now() - TRENDING_WINDOW_MS) },
    publication: { status: "ACTIVE", owner: VISIBLE_OWNER, ...(hideAiSlop ? { aiFlaggedAt: null } : {}) },
    ...(hideAiSlop ? { aiFlaggedAt: null } : {}),
  };
}

/**
 * Fetch the recent-window candidate set and return it ranked by HOTNESS (a
 * time-decayed engagement score; see src/lib/hotness.ts), not by the raw
 * lifetime view counter. Candidates are pulled newest-first - index-backed by
 * @@index([status, publishedAt]) and capped - so the cap only ever drops the
 * oldest tail, never a fresh post the decay would surface. The JS sort mirrors
 * the existing aggregate-then-sort idiom in src/lib/leaderboard.ts.
 */
async function rankedTrendingPosts(where: Prisma.PostWhereInput): Promise<FeedItem[]> {
  const rows = await prisma.post.findMany({
    where,
    orderBy: { publishedAt: "desc" },
    take: CANDIDATE_CAP,
    select: feedPostSelect,
  });
  return rankByHotness(rows, Date.now()).map(toFeedItem);
}

/** Hottest published posts in the trending window, for the home "Trending" rail
 *  + spotlight. Ranked by time-decayed engagement so the order churns day over
 *  day instead of being pinned to the all-time view leader. */
export async function getTrendingPosts(take = 6, hideAiSlop = false): Promise<FeedItem[]> {
  return (await rankedTrendingPosts(baseTrendingWhere(hideAiSlop))).slice(0, take);
}

/** Admin-featured posts (most-recently featured first), for the home spotlight +
 *  "Featured" rail. Featured = featuredAt != null (set by the admin FeatureControl). */
export async function featuredPosts(take = 6, hideAiSlop = false): Promise<FeedItem[]> {
  const posts = await prisma.post.findMany({
    where: {
      status: "PUBLISHED",
      moderation: "NONE",
      author: VISIBLE_OWNER,
      featuredAt: { not: null },
      publication: { status: "ACTIVE", owner: VISIBLE_OWNER, ...(hideAiSlop ? { aiFlaggedAt: null } : {}) },
      ...(hideAiSlop ? { aiFlaggedAt: null } : {}),
    },
    orderBy: { featuredAt: "desc" },
    take,
    select: feedPostSelect,
  });
  return posts.map(toFeedItem);
}

/** Search published posts across all ACTIVE publications. Titles and subtitles
 *  match for every post, but BODY matching is restricted to posts whose body is
 *  actually free to read: substring search over paid bodies is an oracle that
 *  lets anyone binary-search a paywalled post's text out from /?q=. */
export async function searchPosts(q: string, take = 12, hideAiSlop = false): Promise<FeedItem[]> {
  const term = q.trim();
  if (!term) return [];
  const posts = await prisma.post.findMany({
    where: {
      status: "PUBLISHED",
      moderation: "NONE",
      author: VISIBLE_OWNER,
      publication: { status: "ACTIVE", owner: VISIBLE_OWNER, ...(hideAiSlop ? { aiFlaggedAt: null } : {}) },
      ...(hideAiSlop ? { aiFlaggedAt: null } : {}),
      OR: [
        { title: { contains: term, mode: "insensitive" } },
        { subtitle: { contains: term, mode: "insensitive" } },
        {
          AND: [
            { body: { contains: term, mode: "insensitive" } },
            { OR: [{ visibility: "FREE" }, { freeAfter: { lte: new Date() } }] },
          ],
        },
      ],
    },
    orderBy: { publishedAt: "desc" },
    take,
    select: feedPostSelect,
  });
  return posts.map(toFeedItem);
}

/** Trending posts from OTHER publications, so an article page circulates the
 *  site instead of dead-ending into its own publication. Same hotness ranking as
 *  the home rail; the exclusion is pushed into the candidate WHERE so a
 *  publication that dominates the window can't starve the result. */
export async function getElsewherePosts(excludePublicationId: string, take = 4, hideAiSlop = false): Promise<FeedItem[]> {
  const where = { ...baseTrendingWhere(hideAiSlop), publicationId: { not: excludePublicationId } };
  return (await rankedTrendingPosts(where)).slice(0, take);
}

export type PostBrowseSort = "newest" | "trending" | "most-read";
export type PostBrowsePaid = "free" | "paid";

export interface BrowsePostsResult {
  items: FeedItem[];
  hasMore: boolean;
}

/**
 * The /posts library browse: every published post on a live publication,
 * sortable and filterable, with real pagination. This is the keystone reader
 * surface - the home rails, category picks, tag chips, and search overflow
 * all land here.
 */
export async function browsePosts(opts: {
  sort?: PostBrowseSort;
  category?: string;
  tag?: string;
  q?: string;
  paid?: PostBrowsePaid;
  page?: number;
  take?: number;
  hideAiSlop?: boolean;
}): Promise<BrowsePostsResult> {
  const { sort = "newest", category, tag, q, paid, page = 1, take = 24, hideAiSlop = false } = opts;
  const term = q?.trim();
  const now = new Date();
  const freeToRead = { OR: [{ visibility: "FREE" as const }, { freeAfter: { lte: now } }] };

  // Separate AND clauses so the free-filter OR and the search OR never clobber each other.
  const and: Prisma.PostWhereInput[] = [];
  if (paid === "free") and.push(freeToRead);
  // NB: `NOT: { freeAfter: { lte: now } }` would DROP null-freeAfter rows
  // (SQL three-valued logic) - i.e. almost every paid post.
  if (paid === "paid") and.push({ visibility: { not: "FREE" }, OR: [{ freeAfter: null }, { freeAfter: { gt: now } }] });
  if (term) {
    // Body matching stays restricted to readable bodies (see searchPosts: paid
    // bodies are a substring oracle otherwise).
    and.push({
      OR: [
        { title: { contains: term, mode: "insensitive" } },
        { subtitle: { contains: term, mode: "insensitive" } },
        { AND: [{ body: { contains: term, mode: "insensitive" } }, freeToRead] },
      ],
    });
  }
  if (sort === "trending") and.push({ publishedAt: { gte: new Date(now.getTime() - TRENDING_WINDOW_MS) } });

  const where: Prisma.PostWhereInput = {
    status: "PUBLISHED",
    moderation: "NONE",
    author: VISIBLE_OWNER,
    publication: { status: "ACTIVE", owner: VISIBLE_OWNER, ...(category ? { category } : {}), ...(hideAiSlop ? { aiFlaggedAt: null } : {}) },
    ...(hideAiSlop ? { aiFlaggedAt: null } : {}),
    ...(tag ? { tags: { has: tag } } : {}),
    ...(and.length > 0 ? { AND: and } : {}),
  };

  // Trending can't be a DB skip/take: it's ranked by a computed time-decay score
  // (src/lib/hotness.ts), not a column. Fetch the filtered candidate window
  // newest-first (index-backed, capped), rank by hotness, then paginate that
  // bounded list in memory. So trending is a finite "what's hot now" set, not an
  // unbounded archive - deep pages past the cap simply end (browse `newest` is
  // the full archive). Every active filter is already baked into `where`, so the
  // candidate set is filter-correct.
  if (sort === "trending") {
    const candidates = await prisma.post.findMany({
      where,
      orderBy: { publishedAt: "desc" },
      take: CANDIDATE_CAP,
      select: feedPostSelect,
    });
    const ranked = rankByHotness(candidates, Date.now());
    const start = (Math.max(1, page) - 1) * take;
    return { items: ranked.slice(start, start + take).map(toFeedItem), hasMore: ranked.length > start + take };
  }

  const orderBy: Prisma.PostOrderByWithRelationInput[] =
    sort === "most-read" ? [{ viewCount: "desc" }, { publishedAt: "desc" }] : [{ publishedAt: "desc" }];

  const rows = await prisma.post.findMany({
    where,
    orderBy,
    skip: (Math.max(1, page) - 1) * take,
    take: take + 1, // one extra row = an older page exists
    select: feedPostSelect,
  });
  return { items: rows.slice(0, take).map(toFeedItem), hasMore: rows.length > take };
}

export interface StudioPost {
  id: string;
  pubSlug: string;
  publicationTitle: string;
  slug: string;
  title: string;
  status: string; // DRAFT | PUBLISHED
  visibility: string;
  publishedAt: string | null;
  updatedAt: string;
  likeCount: number;
  commentCount: number;
  viewCount: number;
}

/** All of a user's posts across every publication they own, drafts first then most
 *  recently touched, for the writing-first studio. */
export async function getMyPosts(userId: string, take = 40): Promise<StudioPost[]> {
  const rows = await prisma.post.findMany({
    where: {
      OR: [
        { authorId: userId }, // posts I wrote (as an author on someone's publication)
        { publication: { ownerId: userId } }, // publications I founded
        { publication: { members: { some: { userId, status: "ACTIVE", role: "CO_OWNER" } } } }, // publications I co-own
      ],
    },
    orderBy: [{ status: "asc" }, { updatedAt: "desc" }], // DRAFT < PENDING_REVIEW < PUBLISHED, then recent
    take,
    select: {
      id: true,
      slug: true,
      title: true,
      status: true,
      visibility: true,
      publishedAt: true,
      updatedAt: true,
      likeCount: true,
      commentCount: true,
      viewCount: true,
      publication: { select: { slug: true, title: true } },
    },
  });
  return rows.map((p) => ({
    id: p.id,
    pubSlug: p.publication.slug,
    publicationTitle: p.publication.title,
    slug: p.slug,
    title: p.title,
    status: p.status,
    visibility: p.visibility,
    publishedAt: p.publishedAt ? p.publishedAt.toISOString() : null,
    updatedAt: p.updatedAt.toISOString(),
    likeCount: p.likeCount,
    commentCount: p.commentCount,
    viewCount: p.viewCount,
  }));
}

export interface PostEditData {
  id: string;
  publicationId: string;
  publicationSlug: string;
  slug: string;
  title: string;
  subtitle: string | null;
  body: string;
  coverImageUrl: string | null;
  coverPos: string | null;
  visibility: string;
  minTierLevel: number | null;
  unlockPrice: string | null;
  freeAfter: string | null; // ISO; null = stays paid (no auto-free)
  scheduledFor: string | null; // ISO; set when status is SCHEDULED
  tags: string[];
  status: string;
  canPublishDirectly: boolean; // founder/co-owner publish directly; authors submit for review
  revisedAt: string; // ISO; the editor's stale-write base (content edits only, see editPostAction)
  polls: {
    id: string;
    question: string;
    allowMultiple: boolean;
    resultsVisibility: string;
    voterVisibility: string;
    closesAt: string | null; // ISO
    options: { id: string; label: string }[];
  }[];
}

/** Editable fields for a post. Returns null unless the viewer may edit it (founder/co-owner, or the post's own author). */
export async function getPostForEdit(postId: string, userId: string): Promise<PostEditData | null> {
  const p = await prisma.post.findUnique({
    where: { id: postId },
    select: {
      id: true,
      publicationId: true,
      slug: true,
      title: true,
      subtitle: true,
      body: true,
      coverImageUrl: true,
      coverPos: true,
      visibility: true,
      minTierLevel: true,
      unlockPrice: true,
      freeAfter: true,
      scheduledFor: true,
      tags: true,
      status: true,
      authorId: true,
      revisedAt: true,
      publication: { select: { slug: true, ownerId: true, members: { where: { userId, status: "ACTIVE" }, select: { role: true } } } },
      polls: {
        orderBy: { sortOrder: "asc" },
        select: {
          id: true,
          question: true,
          allowMultiple: true,
          resultsVisibility: true,
          voterVisibility: true,
          closesAt: true,
          options: { orderBy: { sortOrder: "asc" }, select: { id: true, label: true } },
        },
      },
    },
  });
  if (!p) return null;
  // Founder/co-owner may edit any post; an author may edit only their own.
  const role = p.publication.ownerId === userId ? "OWNER" : (p.publication.members[0]?.role ?? null);
  const canEdit = role === "OWNER" || role === "CO_OWNER" || (role === "AUTHOR" && p.authorId === userId);
  if (!canEdit) return null;
  return {
    id: p.id,
    publicationId: p.publicationId,
    publicationSlug: p.publication.slug,
    slug: p.slug,
    title: p.title,
    subtitle: p.subtitle,
    body: p.body,
    coverImageUrl: p.coverImageUrl,
    coverPos: p.coverPos,
    visibility: p.visibility,
    minTierLevel: p.minTierLevel,
    unlockPrice: p.unlockPrice ? toMoneyString(money(p.unlockPrice.toString())) : null,
    freeAfter: p.freeAfter ? p.freeAfter.toISOString() : null,
    scheduledFor: p.scheduledFor ? p.scheduledFor.toISOString() : null,
    tags: p.tags,
    status: p.status,
    canPublishDirectly: role === "OWNER" || role === "CO_OWNER",
    revisedAt: p.revisedAt.toISOString(),
    polls: p.polls.map((pl) => ({
      id: pl.id,
      question: pl.question,
      allowMultiple: pl.allowMultiple,
      resultsVisibility: pl.resultsVisibility,
      voterVisibility: pl.voterVisibility,
      closesAt: pl.closesAt ? pl.closesAt.toISOString() : null,
      options: pl.options.map((o) => ({ id: o.id, label: o.label })),
    })),
  };
}

export interface DashboardPost {
  id: string;
  slug: string;
  title: string;
  visibility: string;
  minTierLevel: number | null;
  hasUnlockPrice: boolean;
  status: string;
  publishedAt: string | null;
  likeCount: number;
  commentCount: number;
  viewCount: number;
  scheduledFor: string | null;
  tags: string[];
}

/** All posts (drafts + published) for a publication the owner is managing. */
export async function getDashboardPosts(publicationId: string): Promise<DashboardPost[]> {
  const rows = await prisma.post.findMany({
    where: { publicationId },
    orderBy: [{ status: "asc" }, { publishedAt: "desc" }, { createdAt: "desc" }],
    select: { id: true, slug: true, title: true, visibility: true, minTierLevel: true, unlockPrice: true, status: true, publishedAt: true, scheduledFor: true, tags: true, likeCount: true, commentCount: true, viewCount: true },
  });
  return rows.map((p) => ({
    id: p.id,
    slug: p.slug,
    title: p.title,
    visibility: p.visibility,
    minTierLevel: p.minTierLevel,
    hasUnlockPrice: p.unlockPrice != null,
    status: p.status,
    publishedAt: p.publishedAt ? p.publishedAt.toISOString() : null,
    scheduledFor: p.scheduledFor ? p.scheduledFor.toISOString() : null,
    tags: p.tags,
    likeCount: p.likeCount,
    commentCount: p.commentCount,
    viewCount: p.viewCount,
  }));
}

export interface RelatedPost {
  slug: string;
  title: string;
  subtitle: string | null;
  coverImageUrl: string | null;
  publishedAt: string | null;
  locked: boolean; // paid post still behind its paywall (freeAfter not yet elapsed)
}

/** Other recent published posts in the same publication (for "more from", so articles don't dead-end). */
export async function getMoreFromPublication(publicationId: string, excludePostId: string, take = 4): Promise<RelatedPost[]> {
  const rows = await prisma.post.findMany({
    // Same-publication rail on the post page (which already gates the publication +
    // owner). Still exclude individually-moderated posts and posts by a moderated
    // author (a guest author can be banned while the publication stays live).
    where: { publicationId, status: "PUBLISHED", moderation: "NONE", author: VISIBLE_OWNER, id: { not: excludePostId } },
    orderBy: { publishedAt: "desc" },
    take,
    select: { slug: true, title: true, subtitle: true, coverImageUrl: true, publishedAt: true, visibility: true, freeAfter: true },
  });
  const now = Date.now();
  return rows.map((p) => ({
    slug: p.slug,
    title: p.title,
    subtitle: p.subtitle,
    coverImageUrl: p.coverImageUrl,
    publishedAt: p.publishedAt ? p.publishedAt.toISOString() : null,
    locked: p.visibility !== "FREE" && !(p.freeAfter && now >= p.freeAfter.getTime()),
  }));
}

export interface CommentMediaView {
  id: string;
  url: string;
  type: string; // MIME
  kind: "IMAGE" | "VIDEO";
}

export interface CommentView {
  id: string;
  body: string;
  authorId: string;
  authorName: string;
  authorUuid: string | null;
  authorCosmetics: NameCosmetics;
  parentId: string | null;
  createdAt: string;
  media: CommentMediaView[];
}

/** Threaded comments for a post (1 level), newest roots first. Moderator-removed
 *  attachments (removedAt set) never reach the page. */
export async function getComments(postId: string): Promise<CommentView[]> {
  const rows = await prisma.postComment.findMany({
    // A suspended/banned commenter's comments drop out of the public thread too.
    where: { postId, author: VISIBLE_OWNER },
    orderBy: { createdAt: "asc" },
    take: 500,
    select: {
      id: true,
      body: true,
      parentId: true,
      createdAt: true,
      author: { select: authorSelect },
      media: {
        where: { removedAt: null },
        orderBy: { createdAt: "asc" },
        select: { id: true, url: true, type: true, kind: true },
      },
    },
  });
  return rows.map((c) => ({
    id: c.id,
    body: c.body,
    authorId: c.author.id,
    authorName: displayNameOf(c.author),
    authorUuid: c.author.minecraftLink?.uuid ?? null,
    authorCosmetics: toCosmetics(c.author),
    parentId: c.parentId,
    createdAt: c.createdAt.toISOString(),
    media: c.media.map((m) => ({ id: m.id, url: m.url, type: m.type, kind: m.kind })),
  }));
}
