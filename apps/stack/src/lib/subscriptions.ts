import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { money, toMoneyString } from "@/lib/money";

/** Reader-facing reads for the "My subscriptions" hub. */

export interface MySubscription {
  id: string;
  publicationSlug: string;
  publicationTitle: string;
  publicationLogoUrl: string | null;
  tierName: string;
  interval: string;
  priceAmount: string;
  status: string;
  autoRenew: boolean;
  currentPeriodEnd: string;
  /** When a PAST_DUE subscription loses access if the wallet stays short. */
  graceEndsAt: string;
  /** A scheduled plan change, applied at the next renewal (null when none). */
  pendingTierName: string | null;
  pendingInterval: string | null;
  pendingPriceAmount: string | null;
  /** Latest billing events, newest first (PAID and FAILED both shown). */
  charges: { id: string; gross: string; status: string; createdAt: string }[];
}

export async function getMySubscriptions(userId: string): Promise<MySubscription[]> {
  const rows = await prisma.subscription.findMany({
    where: { subscriberId: userId },
    orderBy: [{ status: "asc" }, { currentPeriodEnd: "desc" }],
    select: {
      id: true,
      interval: true,
      priceAmount: true,
      status: true,
      autoRenew: true,
      currentPeriodEnd: true,
      pendingTierId: true,
      pendingInterval: true,
      pendingPriceAmount: true,
      tier: { select: { name: true } },
      publication: { select: { slug: true, title: true, logoUrl: true } },
      charges: { orderBy: { createdAt: "desc" }, take: 6, select: { id: true, gross: true, status: true, createdAt: true } },
    },
  });
  // pendingTierId is a plain column (no relation); resolve the names in one batch.
  const pendingIds = [...new Set(rows.map((r) => r.pendingTierId).filter((id): id is string => !!id))];
  const pendingTiers = pendingIds.length
    ? await prisma.subscriptionTier.findMany({ where: { id: { in: pendingIds } }, select: { id: true, name: true } })
    : [];
  const pendingName = new Map(pendingTiers.map((t) => [t.id, t.name]));
  const graceMs = env.subscriptionGraceDays() * 24 * 60 * 60 * 1000;

  return rows.map((s) => ({
    id: s.id,
    publicationSlug: s.publication.slug,
    publicationTitle: s.publication.title,
    publicationLogoUrl: s.publication.logoUrl,
    tierName: s.tier.name,
    interval: s.interval,
    priceAmount: toMoneyString(money(s.priceAmount.toString())),
    status: s.status,
    autoRenew: s.autoRenew,
    currentPeriodEnd: s.currentPeriodEnd.toISOString(),
    graceEndsAt: new Date(s.currentPeriodEnd.getTime() + graceMs).toISOString(),
    pendingTierName: s.pendingTierId ? (pendingName.get(s.pendingTierId) ?? null) : null,
    pendingInterval: s.pendingInterval,
    pendingPriceAmount: s.pendingPriceAmount ? toMoneyString(money(s.pendingPriceAmount.toString())) : null,
    charges: s.charges.map((c) => ({
      id: c.id,
      gross: toMoneyString(money(c.gross.toString())),
      status: c.status,
      createdAt: c.createdAt.toISOString(),
    })),
  }));
}

export interface MyPass {
  id: string;
  publicationSlug: string;
  publicationTitle: string;
  expiresAt: string;
  active: boolean;
}

export async function getMyPasses(userId: string): Promise<MyPass[]> {
  const now = new Date();
  const rows = await prisma.pass.findMany({
    where: { holderId: userId },
    orderBy: { expiresAt: "desc" },
    take: 50,
    select: { id: true, expiresAt: true, publication: { select: { slug: true, title: true } } },
  });
  return rows.map((p) => ({
    id: p.id,
    publicationSlug: p.publication.slug,
    publicationTitle: p.publication.title,
    expiresAt: p.expiresAt.toISOString(),
    active: p.expiresAt > now,
  }));
}

export interface MyUnlock {
  id: string;
  publicationSlug: string;
  postSlug: string;
  postTitle: string;
  createdAt: string;
}

export async function getMyUnlocks(userId: string): Promise<MyUnlock[]> {
  const rows = await prisma.postUnlock.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, createdAt: true, post: { select: { slug: true, title: true, publication: { select: { slug: true } } } } },
  });
  return rows.map((u) => ({
    id: u.id,
    publicationSlug: u.post.publication.slug,
    postSlug: u.post.slug,
    postTitle: u.post.title,
    createdAt: u.createdAt.toISOString(),
  }));
}
