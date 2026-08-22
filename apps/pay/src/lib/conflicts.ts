import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import type { ConflictStatus } from "@/generated/prisma/enums";

/**
 * Admin review surface for identity conflicts (surfaced by unify, never
 * auto-merged). A DISCORD_MULTIPLE_MC conflict means one Discord linked
 * different Minecraft accounts across sites - which is against DemocracyCraft
 * rules (alts). The operator reviews each and flags / resolves / dismisses it.
 */

export interface ConflictAccount {
  site: string;
  siteUserId: string;
  mcUuid: string | null;
  mcName: string | null;
  linkedOnSite: boolean;
}

export interface ConflictRow {
  id: string;
  kind: string;
  status: ConflictStatus;
  discordId: string | null;
  mcUuid: string | null;
  identityId: string | null; // canonical Identity row, for the admin detail link
  canonical: { mcUuid: string | null; mcName: string | null; provenSite: string | null } | null;
  accounts: ConflictAccount[];
  detail: unknown;
  note: string | null;
  reviewedBy: string | null;
  reviewedByLabel: string | null; // reviewer's email/name, resolved from User
  reviewedAt: Date | null;
  createdAt: Date;
}

export const CONFLICT_PAGE_SIZE = 25;

export interface ConflictPage {
  rows: ConflictRow[];
  total: number;
  openCount: number;
  totalPages: number;
  page: number;
}

/**
 * One page of conflicts: OPEN first (needs action, newest first), then actioned
 * (newest first). Identity, site-link and reviewer lookups are batched per page,
 * never per row.
 */
export async function listConflictsPage(pageArg = 1): Promise<ConflictPage> {
  const [total, openCount] = await Promise.all([prisma.identityConflict.count(), countOpenConflicts()]);
  const totalPages = Math.max(1, Math.ceil(total / CONFLICT_PAGE_SIZE));
  const page = Math.min(Math.max(1, pageArg), totalPages);
  const offset = (page - 1) * CONFLICT_PAGE_SIZE;

  const conflicts =
    offset < openCount
      ? await prisma.identityConflict.findMany({
          where: { status: "OPEN" },
          orderBy: { createdAt: "desc" },
          skip: offset,
          take: CONFLICT_PAGE_SIZE,
        })
      : [];
  const remaining = CONFLICT_PAGE_SIZE - conflicts.length;
  if (remaining > 0) {
    conflicts.push(
      ...(await prisma.identityConflict.findMany({
        where: { status: { not: "OPEN" } },
        orderBy: { createdAt: "desc" },
        skip: Math.max(0, offset - openCount),
        take: remaining,
      })),
    );
  }

  const discordIds = [...new Set(conflicts.map((c) => c.discordId).filter((v): v is string => !!v))];
  const mcUuids = [...new Set(conflicts.map((c) => c.mcUuid).filter((v): v is string => !!v))];
  const reviewerIds = [...new Set(conflicts.map((c) => c.reviewedBy).filter((v): v is string => !!v))];

  const [identities, uuidLinks, reviewers] = await Promise.all([
    discordIds.length || mcUuids.length
      ? prisma.identity.findMany({
          where: { OR: [{ discordId: { in: discordIds } }, { mcUuid: { in: mcUuids } }] },
          include: { siteLinks: { orderBy: { site: "asc" } } },
        })
      : [],
    mcUuids.length
      ? prisma.siteLink.findMany({ where: { mcUuid: { in: mcUuids } }, orderBy: { site: "asc" } })
      : [],
    reviewerIds.length
      ? prisma.user.findMany({ where: { id: { in: reviewerIds } }, select: { id: true, name: true, email: true } })
      : [],
  ]);

  const identByDiscord = new Map<string, (typeof identities)[number]>();
  const identByUuid = new Map<string, (typeof identities)[number]>();
  for (const i of identities) {
    identByDiscord.set(i.discordId, i);
    if (i.mcUuid) identByUuid.set(i.mcUuid, i);
  }
  const linksByUuid = new Map<string, typeof uuidLinks>();
  for (const l of uuidLinks) {
    if (!l.mcUuid) continue;
    const list = linksByUuid.get(l.mcUuid) ?? [];
    list.push(l);
    linksByUuid.set(l.mcUuid, list);
  }
  const reviewerLabel = new Map(reviewers.map((u) => [u.id, u.email ?? u.name ?? u.id]));

  const toAccount = (s: {
    site: string;
    siteUserId: string;
    mcUuid: string | null;
    mcName: string | null;
    linkedOnSite: boolean;
  }): ConflictAccount => ({
    site: s.site,
    siteUserId: s.siteUserId,
    mcUuid: s.mcUuid,
    mcName: s.mcName,
    linkedOnSite: s.linkedOnSite,
  });

  const rows: ConflictRow[] = conflicts.map((c) => {
    // One Discord -> multiple MC: the canonical identity + every site link.
    // One MC -> multiple Discord: every site link carrying that MC uuid, plus
    // the canonical holder of the uuid when one exists.
    const identity = c.discordId ? identByDiscord.get(c.discordId) : c.mcUuid ? identByUuid.get(c.mcUuid) : undefined;
    const accounts = c.discordId
      ? (identity?.siteLinks ?? []).map(toAccount)
      : (linksByUuid.get(c.mcUuid ?? "") ?? []).map(toAccount);

    return {
      id: c.id,
      kind: c.kind,
      status: c.status,
      discordId: c.discordId,
      mcUuid: c.mcUuid,
      identityId: identity?.id ?? null,
      canonical: identity
        ? { mcUuid: identity.mcUuid, mcName: identity.mcName, provenSite: identity.provenSite }
        : null,
      accounts,
      detail: c.detail,
      note: c.note,
      reviewedBy: c.reviewedBy,
      reviewedByLabel: c.reviewedBy ? (reviewerLabel.get(c.reviewedBy) ?? c.reviewedBy) : null,
      reviewedAt: c.reviewedAt,
      createdAt: c.createdAt,
    };
  });

  return { rows, total, openCount, totalPages, page };
}

export async function countOpenConflicts(): Promise<number> {
  return prisma.identityConflict.count({ where: { status: "OPEN" } });
}

/** Set a conflict's status (+ optional note) and write an audit-log entry. */
export async function setConflictStatus(
  id: string,
  status: ConflictStatus,
  note: string | null,
  reviewerId: string,
): Promise<void> {
  await prisma.identityConflict.update({
    where: { id },
    data: { status, note, reviewedBy: reviewerId, reviewedAt: new Date() },
  });
  await audit(reviewerId, `conflict.${status.toLowerCase()}`, { conflictId: id, status, note });
}
