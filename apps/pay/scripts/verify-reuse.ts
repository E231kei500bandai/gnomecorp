/**
 * Read-only reuse sanity check: resolve a real linked identity (the same call a
 * site's link page makes) and show what a reuse offer would carry. Run with prod
 * DATABASE_URL. Prints only the public MC name + site keys.
 */
import "dotenv/config";
import { prisma } from "@/lib/db";
import { resolveCanonicalLink } from "@/lib/identity";

async function main() {
  const linked = await prisma.identity.findFirst({
    where: { mcUuid: { not: null }, linkStatus: "ACTIVE" },
  });
  if (!linked) {
    console.log("no linked identities found");
    return;
  }
  const r = await resolveCanonicalLink(linked.discordId);
  console.log(
    `resolve(real discordId) -> found=${r.found} mcName=${r.mcName} linkStatus=${r.linkStatus} sites=[${r.sites
      .map((s) => `${s.site}:${s.linkedOnSite ? "linked" : "unlinked"}`)
      .join(", ")}]`,
  );
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
