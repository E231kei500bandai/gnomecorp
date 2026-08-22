import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { awardGlyph } from "@/lib/awards/catalog";
import { displayNameOf } from "@/lib/name-style";
import { formatMoney, money } from "@/lib/money";

/** Admin moderation list for reader awards. The message is the only user-generated
 *  surface, so search covers it (and the post title). */

export const AWARD_ADMIN_STATUSES = ["live", "removed", "all"] as const;
const PAGE_SIZE = 30;

export interface AdminAwardRow {
  id: string;
  emoji: string;
  amount: string; // formatted gross
  from: string;
  isPrivate: boolean;
  postTitle: string;
  postHref: string;
  message: string | null;
  removed: boolean;
  at: string; // ISO
}

export interface AdminAwardsList {
  rows: AdminAwardRow[];
  total: number;
  page: number;
  totalPages: number;
}

export async function getAdminAwards(opts: { status?: string; q?: string; page?: number }): Promise<AdminAwardsList> {
  const status = (AWARD_ADMIN_STATUSES as readonly string[]).includes(opts.status ?? "") ? opts.status : "live";
  const page = Math.max(1, opts.page ?? 1);

  const where: Prisma.PostAwardWhereInput = {};
  if (status === "live") where.removedAt = null;
  else if (status === "removed") where.removedAt = { not: null };
  if (opts.q) {
    where.OR = [
      { message: { contains: opts.q, mode: "insensitive" } },
      { post: { title: { contains: opts.q, mode: "insensitive" } } },
    ];
  }

  const [rows, total] = await Promise.all([
    prisma.postAward.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: {
        id: true,
        awardKey: true,
        amountPaid: true,
        message: true,
        isPrivate: true,
        removedAt: true,
        createdAt: true,
        user: { select: { displayName: true, name: true, minecraftLink: { select: { playerName: true } } } },
        post: { select: { slug: true, title: true, publication: { select: { slug: true } } } },
      },
    }),
    prisma.postAward.count({ where }),
  ]);

  return {
    rows: rows.map((r) => ({
      id: r.id,
      emoji: awardGlyph(r.awardKey),
      amount: formatMoney(money(r.amountPaid.toString())),
      from: displayNameOf(r.user),
      isPrivate: r.isPrivate,
      postTitle: r.post.title,
      postHref: `/p/${r.post.publication.slug}/${r.post.slug}`,
      message: r.message,
      removed: r.removedAt != null,
      at: r.createdAt.toISOString(),
    })),
    total,
    page,
    totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
  };
}
