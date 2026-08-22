import "dotenv/config";
import { prisma } from "@/lib/db";
import { seedGovReliefCampaigns } from "@/lib/gov-relief";

/**
 * Seeds the temporary "Government Relief" campaigns (one per Redmont department).
 * Idempotent. Campaigns come up ACTIVE but UNFEATURED. Confirm the send path, then
 * feature them from the admin campaigns panel to launch publicly.
 *
 *   npm run seed:gov-relief
 *
 * On production the same thing is available as the admin "Seed Government Relief"
 * button (no DB access needed); this script is for local/CLI use.
 */
async function main(): Promise<void> {
  const owner =
    (await prisma.user.findFirst({ where: { role: "SUPER_ADMIN" }, select: { id: true } })) ??
    (await prisma.user.findFirst({ where: { role: "ADMIN" }, select: { id: true } }));
  if (!owner) throw new Error("No SUPER_ADMIN or ADMIN user found to own the campaigns. Create one first.");

  const { created, updated } = await seedGovReliefCampaigns(owner.id);
  console.log(`Government Relief campaigns: ${created} created, ${updated} refreshed. ACTIVE but UNFEATURED.`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
