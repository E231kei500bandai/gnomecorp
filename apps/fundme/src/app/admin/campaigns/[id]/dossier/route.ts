import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getCampaignDossier } from "@/lib/dossier";
import { audit } from "@/lib/audit";

/** Complete per-campaign evidence dossier (JSON) for audits / investigations. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user || !can(user.role, "campaigns", "read")) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  const { id } = await params;
  const dossier = await getCampaignDossier(id);
  if (!dossier) {
    return new NextResponse("Subject not found. A deleted campaign is reconstructable only from the audit trail.", { status: 404 });
  }
  await audit({ actorType: "ADMIN", actorId: user.id, action: "dossier.campaign.exported", targetType: "campaign", targetId: id });
  return new NextResponse(JSON.stringify(dossier, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="dossier-campaign-${id}.json"`,
    },
  });
}
