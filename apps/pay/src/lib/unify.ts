import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import type { SiteKey } from "@/lib/env";
import type { ExportItem } from "@/lib/sites/types";
import { roleForLinkedUuid } from "@/lib/roles";

/**
 * Unify one site's export into the canonical Identity store.
 *
 * For each item we ensure an Identity (keyed on discordId), reconcile the
 * canonical Minecraft link, and upsert the per-(identity, site) SiteLink mirror
 * (incl. cached balance). Mismatches are FLAGGED, never auto-merged:
 *   - DISCORD_MULTIPLE_MC: same Discord, a different MC than the canonical one.
 *   - MC_MULTIPLE_DISCORD: an MC already canonical for a different Discord.
 * Idempotent: safe to re-run (upserts + conflict de-dup on OPEN status).
 */

type PrismaSite = "FUNDME" | "STACK";
type ConflictKindT = "DISCORD_MULTIPLE_MC" | "MC_MULTIPLE_DISCORD";

const SITE_ENUM: Record<SiteKey, PrismaSite> = {
  FUNDME: "FUNDME",
  STACK: "STACK",
};

export interface UnifyReport {
  site: SiteKey;
  processed: number;
  skippedNoDiscord: number;
  identitiesCreated: number;
  siteLinksUpserted: number;
  canonicalLinksSet: number;
  conflictsFlagged: number;
}

export async function unifySite(site: SiteKey, items: ExportItem[]): Promise<UnifyReport> {
  const siteEnum = SITE_ENUM[site];
  const report: UnifyReport = {
    site,
    processed: 0,
    skippedNoDiscord: 0,
    identitiesCreated: 0,
    siteLinksUpserted: 0,
    canonicalLinksSet: 0,
    conflictsFlagged: 0,
  };

  for (const item of items) {
    report.processed++;
    const discordId = item.discordId;
    if (!discordId) {
      report.skippedNoDiscord++;
      continue;
    }

    let identity = await prisma.identity.findUnique({ where: { discordId } });
    if (!identity) {
      identity = await prisma.identity.create({ data: { discordId } });
      report.identitiesCreated++;
    }

    // Only ACTIVE links are canonical-eligible.
    const activeMc = item.mcUuid && item.linkStatus === "ACTIVE" ? item.mcUuid : null;
    const linkedAt = item.mcLinkedAt ? new Date(item.mcLinkedAt) : null;

    if (activeMc) {
      if (!identity.mcUuid) {
        // Make sure this MC isn't already canonical for a DIFFERENT identity.
        const owner = await prisma.identity.findUnique({ where: { mcUuid: activeMc } });
        if (owner && owner.discordId !== discordId) {
          if (
            await flagConflict("MC_MULTIPLE_DISCORD", discordId, activeMc, {
              mcUuid: activeMc,
              discordId,
              otherDiscordId: owner.discordId,
              site,
              siteUserId: item.siteUserId,
            })
          ) {
            report.conflictsFlagged++;
          }
        } else {
          identity = await prisma.identity.update({
            where: { id: identity.id },
            data: {
              mcUuid: activeMc,
              mcName: item.mcName,
              linkStatus: "ACTIVE",
              provenSite: siteEnum,
              linkedAt,
              lastVerifiedAt: new Date(),
            },
          });
          report.canonicalLinksSet++;
        }
      } else if (identity.mcUuid !== activeMc) {
        // Same Discord, different MC than the canonical one.
        if (
          await flagConflict("DISCORD_MULTIPLE_MC", discordId, activeMc, {
            discordId,
            canonicalMcUuid: identity.mcUuid,
            conflictingMcUuid: activeMc,
            site,
            siteUserId: item.siteUserId,
          })
        ) {
          report.conflictsFlagged++;
        }
      } else if (linkedAt && (!identity.linkedAt || linkedAt < identity.linkedAt)) {
        // Consistent link, but this site has earlier provenance.
        await prisma.identity.update({
          where: { id: identity.id },
          data: { linkedAt, provenSite: siteEnum },
        });
      }
    }

    await prisma.siteLink.upsert({
      where: { identityId_site: { identityId: identity.id, site: siteEnum } },
      create: {
        identityId: identity.id,
        site: siteEnum,
        siteUserId: item.siteUserId,
        mcUuid: item.mcUuid,
        mcName: item.mcName,
        linkedOnSite: !!activeMc,
        cachedBalance: item.walletBalance,
        balanceUpdatedAt: new Date(),
      },
      update: {
        siteUserId: item.siteUserId,
        mcUuid: item.mcUuid,
        mcName: item.mcName,
        linkedOnSite: !!activeMc,
        cachedBalance: item.walletBalance,
        balanceUpdatedAt: new Date(),
      },
    });
    report.siteLinksUpserted++;
  }

  return report;
}

export type FinalizeLinkResult =
  | { linked: true; identityId: string; mcName: string }
  | { linked: false; conflict: ConflictKindT };

/**
 * Finalize a FIRST-PARTY (GnomePay-native) link inside an existing transaction: bind
 * the proven mcUuid to the discord's canonical Identity, conflict-guarded exactly like
 * unifySite (never a blind mcUuid write, which would throw P2002 instead of surfacing
 * a reviewable conflict). The caller credits the deposit + records the ProcessedPosting
 * + marks the challenge in the SAME tx. A flagged conflict is NOT linked; an admin
 * resolves the IdentityConflict.
 */
export async function finalizeFirstPartyLink(
  tx: Prisma.TransactionClient,
  params: { discordId: string; mcUuid: string; mcName: string | null },
): Promise<FinalizeLinkResult> {
  const { discordId, mcUuid } = params;
  const mcName = params.mcName?.trim() || mcUuid.slice(0, 8);

  let identity = await tx.identity.findUnique({ where: { discordId } });
  if (!identity) identity = await tx.identity.create({ data: { discordId } });

  if (!identity.mcUuid) {
    // This MC must not already be canonical for a DIFFERENT identity.
    const owner = await tx.identity.findUnique({ where: { mcUuid } });
    if (owner && owner.discordId !== discordId) {
      await flagConflictTx(tx, "MC_MULTIPLE_DISCORD", discordId, mcUuid, {
        mcUuid,
        discordId,
        otherDiscordId: owner.discordId,
        site: "GNOMEPAY",
      });
      return { linked: false, conflict: "MC_MULTIPLE_DISCORD" };
    }
    const updated = await tx.identity.update({
      where: { id: identity.id },
      data: { mcUuid, mcName, linkStatus: "ACTIVE", provenSite: "GNOMEPAY", linkedAt: new Date(), lastVerifiedAt: new Date() },
    });
    await applyRootedRole(tx, discordId, mcUuid);
    return { linked: true, identityId: updated.id, mcName };
  }
  if (identity.mcUuid !== mcUuid) {
    // Same Discord, a different MC than the canonical one.
    await flagConflictTx(tx, "DISCORD_MULTIPLE_MC", discordId, mcUuid, {
      discordId,
      canonicalMcUuid: identity.mcUuid,
      conflictingMcUuid: mcUuid,
      site: "GNOMEPAY",
    });
    return { linked: false, conflict: "DISCORD_MULTIPLE_MC" };
  }
  // Already linked to this exact MC: idempotent success.
  await applyRootedRole(tx, discordId, mcUuid);
  return { linked: true, identityId: identity.id, mcName: identity.mcName ?? mcName };
}

/**
 * Env-rooted role on link: a freshly proven MC uuid in SUPER_ADMIN_MC_UUIDS /
 * ADMIN_MC_UUIDS upgrades the linked user's role. UPGRADE ONLY (updateMany where
 * clauses can never demote; a user without a GnomePay login yet matches nothing);
 * demotion is exclusively the worker's reconcileAdmins self-heal.
 */
async function applyRootedRole(tx: Prisma.TransactionClient, discordId: string, mcUuid: string): Promise<void> {
  const want = roleForLinkedUuid(mcUuid);
  if (!want) return;
  if (want === "SUPER_ADMIN") {
    await tx.user.updateMany({ where: { discordId, role: { not: "SUPER_ADMIN" } }, data: { role: "SUPER_ADMIN" } });
  } else if (want === "ADMIN") {
    await tx.user.updateMany({ where: { discordId, role: "USER" }, data: { role: "ADMIN" } });
  }
}

/** Transactional conflict flag with the same (kind, discordId, mcUuid) de-dup as flagConflict. */
async function flagConflictTx(
  tx: Prisma.TransactionClient,
  kind: ConflictKindT,
  discordId: string | null,
  mcUuid: string | null,
  detail: Prisma.InputJsonObject,
): Promise<void> {
  const existing = await tx.identityConflict.findFirst({ where: { kind, discordId, mcUuid } });
  if (existing) return;
  await tx.identityConflict.create({ data: { kind, discordId, mcUuid, detail, status: "OPEN" } });
}

async function flagConflict(
  kind: ConflictKindT,
  discordId: string | null,
  mcUuid: string | null,
  detail: Prisma.InputJsonObject,
): Promise<boolean> {
  // De-dupe against ANY existing conflict for this (kind, discordId, mcUuid) -
  // not just OPEN ones - so a re-backfill or a re-publish never re-opens a
  // conflict the operator already actioned (FLAGGED / RESOLVED / IGNORED).
  const existing = await prisma.identityConflict.findFirst({
    where: { kind, discordId, mcUuid },
  });
  if (existing) return false;
  await prisma.identityConflict.create({
    data: { kind, discordId, mcUuid, detail, status: "OPEN" },
  });
  return true;
}
