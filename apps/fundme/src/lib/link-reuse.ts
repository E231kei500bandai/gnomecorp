import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { LinkStatus } from "@/generated/prisma/enums";
import { roleForLinkedUuid } from "@/lib/roles";
import { audit } from "@/lib/audit";
import { resolveCanonicalLink, publishUserLinkToGnomePay } from "@/lib/gnomepay-client";

export interface ReuseResult {
  ok: boolean;
  error?: string;
  playerName?: string;
}

/**
 * Adopt, on THIS site, a Minecraft link already proven on another GnomeCorp site
 * (via GnomePay's canonical store) - skipping the micro-deposit. This is the
 * "link once, reuse everywhere" path. It REQUIRES an explicit user action (the
 * link-page button = the step-up) and is audited. Safe: the canonical link is for
 * the SAME Discord account, proven elsewhere by that site's micro-deposit.
 */
export async function reuseLinkFromGnomePay(userId: string): Promise<ReuseResult> {
  const existing = await prisma.minecraftLink.findUnique({ where: { userId } });
  if (existing && existing.status === LinkStatus.ACTIVE) {
    return { ok: false, error: "This account is already linked." };
  }

  const me = await prisma.user.findUnique({ where: { id: userId }, select: { discordId: true } });
  if (!me?.discordId) return { ok: false, error: "No Discord identity on file." };

  const canonical = await resolveCanonicalLink(me.discordId);
  if (!canonical?.found || !canonical.mcUuid || canonical.linkStatus !== "ACTIVE") {
    return { ok: false, error: "No reusable Minecraft link was found." };
  }

  // The MC UUID might already be linked to a DIFFERENT account on this site.
  const claimed = await prisma.minecraftLink.findUnique({ where: { uuid: canonical.mcUuid } });
  if (claimed && claimed.userId !== userId) {
    return { ok: false, error: "That Minecraft account is already linked to another account here." };
  }

  const playerName = canonical.mcName ?? "Unknown";
  await prisma.minecraftLink.upsert({
    where: { userId },
    create: { userId, uuid: canonical.mcUuid, playerName, status: LinkStatus.ACTIVE },
    update: { uuid: canonical.mcUuid, playerName, status: LinkStatus.ACTIVE },
  });

  // Mirror finalizeLink: auto-grant the env-rooted role (SUPER_ADMIN > ADMIN).
  const grantedRole = roleForLinkedUuid(canonical.mcUuid);
  if (grantedRole) {
    await prisma.user.update({ where: { id: userId }, data: { role: grantedRole } });
  }

  await audit({
    actorType: "USER",
    actorId: userId,
    action: "MC_LINK_REUSED_FROM_GNOMEPAY",
    targetType: "MinecraftLink",
    targetId: canonical.mcUuid,
    data: { playerName, sites: canonical.sites },
  });

  // Tell GnomePay this site now has the link too (keeps its cross-site view current).
  await publishUserLinkToGnomePay(userId);

  return { ok: true, playerName };
}
