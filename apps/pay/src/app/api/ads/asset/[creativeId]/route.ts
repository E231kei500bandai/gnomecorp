import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { isSiteAdmin } from "@/lib/rbac";
import { ALLOWED_IMAGE_MIME } from "@/lib/ads/creative";

export const dynamic = "force-dynamic";

/**
 * Serve a creative's stored banner bytes.
 *  - APPROVED creatives are public and long-cached (immutable; a new creative gets
 *    a new id).
 *  - PENDING / REJECTED creatives are served, uncached, only to a signed-in admin
 *    (so the review queue can show the image before approval) OR to the advertiser
 *    who owns it (so the campaign editor shows their own not-yet-approved banner).
 *    Everyone else gets 404.
 *
 *   GET /api/ads/asset/<creativeId>
 */
export async function GET(_req: Request, { params }: { params: Promise<{ creativeId: string }> }) {
  const { creativeId } = await params;
  const creative = await prisma.creative.findUnique({
    where: { id: creativeId },
    select: {
      asset: true,
      assetMime: true,
      status: true,
      campaign: { select: { account: { select: { identityId: true } } } },
    },
  });
  if (!creative || !creative.asset || !creative.assetMime) {
    return new NextResponse("Not found", { status: 404 });
  }
  // Only ever emit a known image content-type (bytes are attacker-supplied and served
  // verbatim; never let a stored mime outside the allowlist reach a browser).
  if (!(ALLOWED_IMAGE_MIME as readonly string[]).includes(creative.assetMime)) {
    return new NextResponse("Not found", { status: 404 });
  }

  const approved = creative.status === "APPROVED";
  if (!approved && !(await canViewUnapproved(creative.campaign.account.identityId))) {
    return new NextResponse("Not found", { status: 404 });
  }

  const body = new Uint8Array(creative.asset);
  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": creative.assetMime,
      "Cache-Control": approved ? "public, max-age=31536000, immutable" : "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/** An admin, or the advertiser who owns the campaign, may see an unapproved banner. */
async function canViewUnapproved(ownerIdentityId: string): Promise<boolean> {
  const user = await getCurrentUser();
  if (!user) return false;
  if (isSiteAdmin(user.role)) return true;
  const row = await prisma.user.findUnique({ where: { id: user.id }, select: { discordId: true } });
  if (!row?.discordId) return false;
  const identity = await prisma.identity.findUnique({ where: { discordId: row.discordId }, select: { id: true } });
  return !!identity && identity.id === ownerIdentityId;
}
