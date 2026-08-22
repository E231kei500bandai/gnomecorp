"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { resolvePeriod } from "@/lib/period";
import { generateReportPack } from "@/lib/report-packs";
import { audit } from "@/lib/audit";

/**
 * Freeze a report pack for a period. The financials area is read-only, so this
 * (a write) is gated on operational admin, not the area capability. The "all"
 * period produces the inception-to-date "initial" packet; anything else is a
 * monthly/custom pack.
 */
export async function generatePackAction(formData: FormData): Promise<void> {
  const me = await requireAdmin();
  const period = resolvePeriod(String(formData.get("period") ?? "").trim());
  const kind = period.key === "all" ? "initial" : "monthly";
  const pack = await generateReportPack(period, kind, me.id);
  await audit({
    actorType: "ADMIN",
    actorId: me.id,
    action: "reportpack.generated",
    targetType: "reportPack",
    targetId: pack.id,
    data: { periodKey: pack.periodKey, kind, contentHash: pack.contentHash },
  });
  revalidatePath("/admin/financials/packs");
}
