import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateInboundSite } from "@/lib/service-inbound";
import { unifySite } from "@/lib/unify";
import { resolveCanonicalLink } from "@/lib/identity";
import type { ExportItem } from "@/lib/sites/types";

export const dynamic = "force-dynamic";

/**
 * A site reports that one of its users linked (or re-synced) their Minecraft
 * account. GnomePay folds it into the canonical Identity store (reusing the same
 * unify logic as the backfill) and returns the resulting canonical link so the
 * caller can detect a conflict (its MC differs from the canonical one).
 *
 * Service-authed: the bearer token identifies the calling site. POST only.
 */
const PublishSchema = z.object({
  siteUserId: z.string().min(1),
  discordId: z.string().min(1),
  mcUuid: z.string().nullable().optional(),
  mcName: z.string().nullable().optional(),
  linkStatus: z.enum(["ACTIVE", "REVOKED"]).nullable().optional(),
  mcLinkedAt: z.string().nullable().optional(),
  walletBalance: z.string().optional(),
});

export async function POST(req: Request) {
  const site = authenticateInboundSite(req);
  if (!site) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "INVALID_JSON" }, { status: 400 });
  }

  const parsed = PublishSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "INVALID_BODY" }, { status: 400 });
  }

  const d = parsed.data;
  const item: ExportItem = {
    siteUserId: d.siteUserId,
    discordId: d.discordId,
    mcUuid: d.mcUuid ?? null,
    mcName: d.mcName ?? null,
    linkStatus: d.linkStatus ?? null,
    walletBalance: d.walletBalance ?? "0.00",
    mcLinkedAt: d.mcLinkedAt ?? null,
  };

  const report = await unifySite(site, [item]);
  const canonical = await resolveCanonicalLink(d.discordId);
  return NextResponse.json({ ok: true, site, report, canonical });
}
