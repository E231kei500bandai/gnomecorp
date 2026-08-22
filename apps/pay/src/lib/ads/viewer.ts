import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";

/**
 * Resolve the signed-in user's canonical Identity (the MC-linked identity that owns
 * ad accounts and publishers), or null if not signed in / not linked. Does NOT
 * redirect, so it is safe on public pages; callers that require a login use
 * requireUser separately.
 */
export async function getViewerIdentity() {
  const user = await getCurrentUser();
  if (!user) return null;
  const row = await prisma.user.findUnique({ where: { id: user.id }, select: { discordId: true } });
  if (!row?.discordId) return null;
  return prisma.identity.findUnique({ where: { discordId: row.discordId } });
}
