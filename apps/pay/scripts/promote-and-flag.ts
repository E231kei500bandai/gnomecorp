/**
 * One-off: promote the operator (owner of the GnomeWhisperer canonical identity)
 * to ADMIN, and flag the known dcsync alts conflict. GnomePay Discord OAuth is
 * identify-only (no email), so we find the operator via their Identity.discordId.
 *   $env:DATABASE_URL=<prod public>; npx tsx scripts/promote-and-flag.ts
 */
import { prisma } from "@/lib/db";
import { setConflictStatus } from "@/lib/conflicts";

const CONFLICT_ID = "cmq0lzyp0000rt88g73200jbp";
const NOTE =
  "Confirmed alts (single person): EvilGrift (FundMe, canonical) + dcsync (Stakes). Against DemocracyCraft rules.";

async function main() {
  const idn = await prisma.identity.findFirst({
    where: { mcName: { equals: "GnomeWhisperer", mode: "insensitive" } },
    select: { discordId: true },
  });
  let reviewerId = "system";

  if (idn) {
    const user = await prisma.user.findFirst({
      where: { discordId: idn.discordId },
      select: { id: true, name: true, discordId: true, role: true },
    });
    if (user) {
      await prisma.user.update({ where: { id: user.id }, data: { role: "ADMIN" } });
      reviewerId = user.id;
      console.log(`promoted operator ${user.name ?? user.id} (discord ${user.discordId}) to ADMIN`);
    } else {
      const all = await prisma.user.findMany({ select: { id: true, name: true, discordId: true, role: true } });
      console.log(`operator discordId ${idn.discordId} has no GnomePay User yet. All users:`);
      for (const u of all) console.log("  ", JSON.stringify(u));
    }
  } else {
    console.log("no GnomeWhisperer identity found");
  }

  await setConflictStatus(CONFLICT_ID, "FLAGGED", NOTE, reviewerId);
  const updated = await prisma.identityConflict.findUnique({
    where: { id: CONFLICT_ID },
    select: { id: true, status: true, note: true, reviewedBy: true, reviewedAt: true },
  });
  console.log("conflict now:", JSON.stringify(updated));
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
