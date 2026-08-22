import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { MediaKind } from "@/generated/prisma/enums";

export const COMMENT_MEDIA_KINDS = ["IMAGE", "VIDEO"];
export const COMMENT_MEDIA_STATUSES = ["live", "removed", "all"];

const PAGE_SIZE = 40;

/**
 * One row shape for both moderation feeds. Comment rows carry commentId/commentBody;
 * post rows carry postStatus. Backs <MediaModerationGrid>.
 */
export interface MediaModerationRow {
  id: string;
  url: string;
  kind: string;
  bytes: number;
  createdAt: string;
  removedAt: string | null;
  authorId: string;
  authorName: string;
  authorUuid: string | null;
  postTitle: string;
  postHref: string;
  commentId?: string;
  commentBody?: string;
  postStatus?: string;
}

export interface MediaAdminList {
  rows: MediaModerationRow[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

function resolveStatus(status?: string): string {
  return status && COMMENT_MEDIA_STATUSES.includes(status) ? status : "live";
}

/**
 * Paginated, filterable moderation feed for user-attached media - comment attachments
 * or inline post-body media, selected by `source`. Defaults to live (not-yet-removed)
 * media, newest first. Merges the two formerly near-identical fetchers; the query and
 * row-mapping differ only where the underlying relation does (comment vs post).
 */
export async function getMediaAdminList(
  source: "comment" | "post",
  opts: { kind?: string; status?: string; q?: string; page?: number } = {},
): Promise<MediaAdminList> {
  const page = Math.max(1, opts.page ?? 1);
  const status = resolveStatus(opts.status);
  const term = opts.q?.trim();
  const kind = opts.kind && COMMENT_MEDIA_KINDS.includes(opts.kind) ? (opts.kind as MediaKind) : undefined;
  const skip = (page - 1) * PAGE_SIZE;
  const meta = (total: number) => ({ page, pageSize: PAGE_SIZE, total, totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)) });

  if (source === "comment") {
    const and: Prisma.CommentMediaWhereInput[] = [];
    if (status === "live") and.push({ removedAt: null });
    else if (status === "removed") and.push({ removedAt: { not: null } });
    if (kind) and.push({ kind });
    if (term) {
      and.push({
        OR: [
          { comment: { body: { contains: term, mode: "insensitive" } } },
          { comment: { post: { title: { contains: term, mode: "insensitive" } } } },
          { comment: { author: { displayName: { contains: term, mode: "insensitive" } } } },
          { comment: { author: { name: { contains: term, mode: "insensitive" } } } },
          { comment: { author: { minecraftLink: { playerName: { contains: term, mode: "insensitive" } } } } },
        ],
      });
    }
    const where: Prisma.CommentMediaWhereInput = and.length ? { AND: and } : {};
    const [rows, total] = await Promise.all([
      prisma.commentMedia.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: PAGE_SIZE,
        include: {
          comment: {
            select: {
              id: true,
              body: true,
              author: { select: { id: true, displayName: true, name: true, minecraftLink: { select: { playerName: true, uuid: true } } } },
              post: { select: { slug: true, title: true, publication: { select: { slug: true } } } },
            },
          },
        },
      }),
      prisma.commentMedia.count({ where }),
    ]);
    return {
      ...meta(total),
      rows: rows.map((m) => ({
        id: m.id,
        url: m.url,
        kind: m.kind,
        bytes: m.bytes,
        createdAt: m.createdAt.toISOString(),
        removedAt: m.removedAt?.toISOString() ?? null,
        commentId: m.comment.id,
        commentBody: m.comment.body,
        authorId: m.comment.author.id,
        authorName:
          m.comment.author.displayName ?? m.comment.author.minecraftLink?.playerName ?? m.comment.author.name ?? m.comment.author.id.slice(0, 8),
        authorUuid: m.comment.author.minecraftLink?.uuid ?? null,
        postTitle: m.comment.post.title,
        postHref: `/p/${m.comment.post.publication.slug}/${m.comment.post.slug}`,
      })),
    };
  }

  const and: Prisma.PostMediaWhereInput[] = [];
  if (status === "live") and.push({ removedAt: null });
  else if (status === "removed") and.push({ removedAt: { not: null } });
  if (kind) and.push({ kind });
  if (term) {
    and.push({
      OR: [
        { post: { title: { contains: term, mode: "insensitive" } } },
        { post: { author: { displayName: { contains: term, mode: "insensitive" } } } },
        { post: { author: { name: { contains: term, mode: "insensitive" } } } },
        { post: { author: { minecraftLink: { playerName: { contains: term, mode: "insensitive" } } } } },
      ],
    });
  }
  const where: Prisma.PostMediaWhereInput = and.length ? { AND: and } : {};
  const [rows, total] = await Promise.all([
    prisma.postMedia.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip,
      take: PAGE_SIZE,
      include: {
        post: {
          select: {
            id: true,
            title: true,
            slug: true,
            status: true,
            author: { select: { id: true, displayName: true, name: true, minecraftLink: { select: { playerName: true, uuid: true } } } },
            publication: { select: { slug: true } },
          },
        },
      },
    }),
    prisma.postMedia.count({ where }),
  ]);
  return {
    ...meta(total),
    rows: rows.map((m) => ({
      id: m.id,
      url: m.url,
      kind: m.kind,
      bytes: m.bytes,
      createdAt: m.createdAt.toISOString(),
      removedAt: m.removedAt?.toISOString() ?? null,
      postStatus: m.post.status,
      authorId: m.post.author.id,
      authorName: m.post.author.displayName ?? m.post.author.minecraftLink?.playerName ?? m.post.author.name ?? m.post.author.id.slice(0, 8),
      authorUuid: m.post.author.minecraftLink?.uuid ?? null,
      postTitle: m.post.title,
      postHref: `/p/${m.post.publication.slug}/${m.post.slug}`,
    })),
  };
}
