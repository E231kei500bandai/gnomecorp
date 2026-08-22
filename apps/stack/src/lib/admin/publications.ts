import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { Decimal, money, toMoneyString } from "@/lib/money";

export const PUBLICATION_STATUSES = ["DRAFT", "PENDING_REVIEW", "ACTIVE", "PAUSED", "SUSPENDED", "ARCHIVED"];

export interface PublicationAdminRow {
  id: string;
  slug: string;
  title: string;
  category: string;
  status: string;
  featured: boolean;
  aiFlagged: boolean;
  ownerName: string;
  ownerUuid: string | null;
  ownerModerated: boolean; // the founder's account is suspended/banned (hides the whole publication)
  escrow: string; // live withdrawable PUBLICATION balance
  mrr: string; // monthly recurring revenue from active/past-due subs
  subscriberCount: number;
  followerCount: number;
  postCount: number;
  createdAt: string;
}

export async function getPublicationAdminList(opts: { status?: string; q?: string; page?: number } = {}): Promise<{
  rows: PublicationAdminRow[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}> {
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = 40;
  const and: Prisma.PublicationWhereInput[] = [];
  if (opts.status && PUBLICATION_STATUSES.includes(opts.status)) and.push({ status: opts.status as Prisma.PublicationWhereInput["status"] });
  if (opts.q?.trim()) and.push({ OR: [{ title: { contains: opts.q.trim(), mode: "insensitive" } }, { slug: { contains: opts.q.trim(), mode: "insensitive" } }] });
  const where: Prisma.PublicationWhereInput = and.length ? { AND: and } : {};

  const [rows, total] = await Promise.all([
    prisma.publication.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { owner: { include: { minecraftLink: true } } },
    }),
    prisma.publication.count({ where }),
  ]);

  const escrowByPub = new Map<string, Decimal>();
  const mrrByPub = new Map<string, Decimal>();
  if (rows.length) {
    const ids = rows.map((r) => r.id);
    const [accts, subs] = await Promise.all([
      // The publication's TOTAL escrow = the founder's base account + every member
      // share account. The trailing `:` on the prefix avoids a cuid-prefix collision.
      prisma.ledgerAccount.findMany({
        where: { OR: ids.flatMap((id) => [{ key: `PUBLICATION:${id}` }, { key: { startsWith: `PUBLICATION:${id}:` } }]) },
        select: { key: true, balance: true },
      }),
      prisma.subscription.findMany({
        where: { publicationId: { in: ids }, status: { in: ["ACTIVE", "PAST_DUE"] } },
        select: { publicationId: true, interval: true, priceAmount: true },
      }),
    ]);
    for (const a of accts) {
      const pubId = a.key!.split(":")[1];
      escrowByPub.set(pubId, (escrowByPub.get(pubId) ?? new Decimal(0)).plus(money(a.balance.toString())));
    }
    for (const s of subs) {
      const monthly = s.interval === "WEEKLY" ? money(s.priceAmount.toString()).times(52).div(12) : money(s.priceAmount.toString());
      mrrByPub.set(s.publicationId, (mrrByPub.get(s.publicationId) ?? new Decimal(0)).plus(monthly));
    }
  }

  return {
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    rows: rows.map((c) => ({
      id: c.id,
      slug: c.slug,
      title: c.title,
      category: c.category,
      status: c.status,
      featured: c.featured,
      aiFlagged: c.aiFlaggedAt != null,
      ownerName: c.owner.minecraftLink?.playerName ?? c.owner.name ?? "?",
      ownerUuid: c.owner.minecraftLink?.uuid ?? null,
      ownerModerated: c.owner.moderation !== "NONE",
      escrow: toMoneyString(escrowByPub.get(c.id) ?? new Decimal(0)),
      mrr: toMoneyString(mrrByPub.get(c.id) ?? new Decimal(0)),
      subscriberCount: c.subscriberCount,
      followerCount: c.followerCount,
      postCount: c.postCount,
      createdAt: c.createdAt.toISOString(),
    })),
  };
}

export interface PublicationModerationRecord {
  id: string;
  slug: string;
  title: string;
  status: string;
  createdAt: string;
  aiFlaggedAt: string | null; // publication-level designation
  ownerName: string;
  ownerUuid: string | null;
  posts: {
    id: string;
    slug: string;
    title: string;
    status: string;
    publishedAt: string | null;
    aiFlaggedAt: string | null; // article-level designation (independent of the publication's)
  }[];
  audit: {
    id: string;
    createdAt: string;
    actorName: string;
    action: string;
    targetLabel: string;
  }[];
}

/**
 * The full moderation record for one publication: its publication-level AI
 * designation, every post's article-level designation state, and the admin
 * audit entries targeting the publication or its posts, with actors and
 * targets resolved to names.
 */
export async function getPublicationModerationRecord(id: string): Promise<PublicationModerationRecord | null> {
  const c = await prisma.publication.findUnique({
    where: { id },
    select: {
      id: true,
      slug: true,
      title: true,
      status: true,
      createdAt: true,
      aiFlaggedAt: true,
      owner: { select: { name: true, minecraftLink: { select: { playerName: true, uuid: true } } } },
      posts: {
        select: { id: true, slug: true, title: true, status: true, publishedAt: true, aiFlaggedAt: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!c) return null;

  const postIds = c.posts.map((p) => p.id);
  const auditRows = await prisma.auditLog.findMany({
    where: {
      action: { startsWith: "admin." },
      OR: [
        { targetType: "publication", targetId: c.id },
        ...(postIds.length ? [{ targetType: "post", targetId: { in: postIds } }] : []),
      ],
    },
    orderBy: { createdAt: "asc" },
  });

  const actorIds = [...new Set(auditRows.flatMap((a) => (a.actorId ? [a.actorId] : [])))];
  const actors = actorIds.length
    ? await prisma.user.findMany({
        where: { id: { in: actorIds } },
        select: { id: true, name: true, minecraftLink: { select: { playerName: true } } },
      })
    : [];
  const actorName = new Map(actors.map((u) => [u.id, u.minecraftLink?.playerName ?? u.name ?? u.id.slice(0, 8)]));
  const postTitle = new Map(c.posts.map((p) => [p.id, p.title]));

  return {
    id: c.id,
    slug: c.slug,
    title: c.title,
    status: c.status,
    createdAt: c.createdAt.toISOString(),
    aiFlaggedAt: c.aiFlaggedAt?.toISOString() ?? null,
    ownerName: c.owner.minecraftLink?.playerName ?? c.owner.name ?? "?",
    ownerUuid: c.owner.minecraftLink?.uuid ?? null,
    posts: c.posts.map((p) => ({
      id: p.id,
      slug: p.slug,
      title: p.title,
      status: p.status,
      publishedAt: p.publishedAt?.toISOString() ?? null,
      aiFlaggedAt: p.aiFlaggedAt?.toISOString() ?? null,
    })),
    audit: auditRows.map((a) => ({
      id: a.id,
      createdAt: a.createdAt.toISOString(),
      actorName: a.actorId ? (actorName.get(a.actorId) ?? a.actorId.slice(0, 8)) : a.actorType,
      action: a.action,
      targetLabel: a.targetType === "post" ? (postTitle.get(a.targetId ?? "") ?? (a.targetId ?? "?")) : c.title,
    })),
  };
}
