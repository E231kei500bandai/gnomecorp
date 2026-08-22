import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { isSiteAdmin } from "@/lib/rbac";

/**
 * Defense-in-depth for money/admin primitives that take a TRUSTED adminId argument
 * (withdrawFirm, refundPurchase, compUnlock): re-verify the id belongs to a site
 * admin (ADMIN or the owner SUPER_ADMIN) and throw (fail-closed) otherwise. The
 * route/action layer already calls requireAdmin()
 * before these run; this guards against a FUTURE second caller (a new route, a batch
 * tool) moving money without that check.
 *
 * Deliberately kept apart from auth.ts: it imports only prisma (no next/headers), so the
 * money primitives - which the background worker imports - stay worker-safe.
 */
export async function assertAdmin(adminId: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: adminId }, select: { role: true } });
  if (!isSiteAdmin(user?.role)) throw new Error(`assertAdmin: ${adminId} is not an admin`);
}
