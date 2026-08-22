import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { displayNameOf } from "@/lib/name-style";

/** Admin post roster (the /admin/posts moderation surface). Mirrors getPublicationAdminList. */

export const POST_STATUSES = ["DRAFT", "PENDING_REVIEW", "SCHEDULED", "PUBLISHED"];
export const POST_MODERATIONS = ["NONE", "SUSPENDED", "BANNED"];

export interface PostAdminRow {
  id: string;
  slug: string;
  title: string;
  status: string;
  moderation: string;
  visibility: string;
  aiFlagged: boolean;
  publicationSlug: string;
  publicationTitle: string;
  authorName: string;
  authorUuid: string | null;
  authorModerated: boolean; // the author's account is suspended/banned (hides the post too)
  ownerModerated: boolean; // the publication owner's account is moderated
  publishedAt: string | null;
  createdAt: string;
}

export async function getPostAdminList(opts: { status?: string; moderation?: string; q?: string; page?: number } = {}): Promise<{
  rows: PostAdminRow[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}> {
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = 40;
  const and: Prisma.PostWhereInput[] = [];
  if (opts.status && POST_STATUSES.includes(opts.status)) and.push({ status: opts.status as Prisma.PostWhereInput["status"] });
  if (opts.moderation && POST_MODERATIONS.includes(opts.moderation)) and.push({ moderation: opts.moderation as Prisma.PostWhereInput["moderation"] });
  if (opts.q?.trim()) {
    const q = opts.q.trim();
    and.push({
      OR: [
        { title: { contains: q, mode: "insensitive" } },
        { slug: { contains: q, mode: "insensitive" } },
        { publication: { slug: { contains: q, mode: "insensitive" } } },
        { publication: { title: { contains: q, mode: "insensitive" } } },
      ],
    });
  }
  const where: Prisma.PostWhereInput = and.length ? { AND: and } : {};

  const [rows, total] = await Promise.all([
    prisma.post.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        slug: true,
        title: true,
        status: true,
        moderation: true,
        visibility: true,
        aiFlaggedAt: true,
        publishedAt: true,
        createdAt: true,
        author: { select: { displayName: true, name: true, moderation: true, minecraftLink: { select: { playerName: true, uuid: true } } } },
        publication: { select: { slug: true, title: true, owner: { select: { moderation: true } } } },
      },
    }),
    prisma.post.count({ where }),
  ]);

  return {
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    rows: rows.map((p) => ({
      id: p.id,
      slug: p.slug,
      title: p.title,
      status: p.status,
      moderation: p.moderation,
      visibility: p.visibility,
      aiFlagged: p.aiFlaggedAt != null,
      publicationSlug: p.publication.slug,
      publicationTitle: p.publication.title,
      authorName: displayNameOf(p.author),
      authorUuid: p.author.minecraftLink?.uuid ?? null,
      authorModerated: p.author.moderation !== "NONE",
      ownerModerated: p.publication.owner.moderation !== "NONE",
      publishedAt: p.publishedAt ? p.publishedAt.toISOString() : null,
      createdAt: p.createdAt.toISOString(),
    })),
  };
}
