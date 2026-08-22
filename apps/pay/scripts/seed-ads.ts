import "dotenv/config";
import { prisma } from "@/lib/db";
import { FIRST_PARTY_PUBLISHERS } from "@/lib/ads/seed-data";
import { PLACEMENTS, zoneId } from "@/lib/ads/placements";
import { addPublisherToken, createPublisherWithToken } from "@/lib/ads/publishers";

/**
 * Idempotent seed of the first-party publishers (GnomeStats, GnomeStack) and their
 * four standard ad units (desktop/mobile header/footer). Re-runnable. A brand-new
 * publisher prints a ONE-TIME service token. A publisher is ACTIVE only once its
 * payout account id is provided via env (STATS/STACK_PAYOUT_ACCOUNT_ID).
 */
async function main() {
  for (const p of FIRST_PARTY_PUBLISHERS) {
    const accountId = Number(process.env[p.payoutAccountEnv] ?? "0");
    const hasPayout = Number.isInteger(accountId) && accountId > 0;

    const existing = await prisma.publisher.findUnique({ where: { slug: p.slug } });
    if (!existing) {
      const { token } = await createPublisherWithToken({
        slug: p.slug,
        name: p.name,
        kind: "FIRST_PARTY",
        status: hasPayout ? "ACTIVE" : "PENDING",
        payoutKind: "FIRM",
        payoutAccountId: hasPayout ? accountId : 0,
        payoutRef: p.payoutRef,
        payoutDelayHours: 0,
        baseUrl: p.baseUrl,
      });
      console.log(`\n== ${p.name} (${p.slug}) created - status ${hasPayout ? "ACTIVE" : "PENDING (no payout account)"}`);
      console.log(`   SERVICE TOKEN (store now, shown once): ${token}\n`);
    } else {
      await prisma.publisher.update({
        where: { slug: p.slug },
        data: { name: p.name, payoutRef: p.payoutRef, baseUrl: p.baseUrl, ...(hasPayout ? { payoutAccountId: accountId } : {}) },
      });
      const activeTokens = await prisma.publisherToken.count({
        where: { publisherId: existing.id, status: "ACTIVE" },
      });
      console.log(`== ${p.name} (${p.slug}) exists (status ${existing.status}, ${activeTokens} active token(s))`);
      if (activeTokens === 0) {
        const token = await addPublisherToken(existing.id, "reseed");
        console.log(`   NEW SERVICE TOKEN (shown once): ${token}`);
      }
    }

    const pub = await prisma.publisher.findUniqueOrThrow({ where: { slug: p.slug } });
    for (const pl of PLACEMENTS) {
      const id = zoneId(p.slug, pl.key);
      await prisma.zone.upsert({
        where: { id },
        create: { id, publisherId: pub.id, name: pl.name, placement: pl.enum, width: pl.width, height: pl.height },
        update: { name: pl.name, placement: pl.enum, width: pl.width, height: pl.height, status: "ACTIVE" },
      });
    }
    console.log(`   units: ${PLACEMENTS.map((pl) => zoneId(p.slug, pl.key)).join(", ")}`);
  }
  console.log("\nSeed complete.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
