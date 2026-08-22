import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getPlayerDossier } from "@/lib/dossier";
import { audit } from "@/lib/audit";

/** Complete per-user evidence dossier (JSON) for audits / investigations. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user || !can(user.role, "players", "read")) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  const { id } = await params;
  const dossier = await getPlayerDossier(id);
  if (!dossier) {
    return new NextResponse("Subject not found. A deleted user is reconstructable only from the audit trail + ProcessedPosting + FirmPayout.", { status: 404 });
  }
  await audit({ actorType: "ADMIN", actorId: user.id, action: "dossier.user.exported", targetType: "user", targetId: id });
  return new NextResponse(JSON.stringify(dossier, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="dossier-user-${id}.json"`,
    },
  });
}
