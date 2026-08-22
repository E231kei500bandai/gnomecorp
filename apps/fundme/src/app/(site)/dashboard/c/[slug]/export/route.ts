import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { buildCampaignBackersCsv } from "@/lib/campaigns";

export const dynamic = "force-dynamic";

/**
 * Backers/rewards CSV export for a campaign owner.
 *   GET /dashboard/c/<slug>/export
 * Returns 401 when signed out and 404 when the campaign isn't the caller's
 * (buildCampaignBackersCsv enforces ownership and returns null otherwise).
 */
export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const user = await getCurrentUser();
  if (!user) return new NextResponse("Unauthorized", { status: 401 });

  const { slug } = await ctx.params;
  const out = await buildCampaignBackersCsv(slug, user.id);
  if (!out) return new NextResponse("Not found", { status: 404 });

  return new NextResponse(out.csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${out.filename}"`,
    },
  });
}
