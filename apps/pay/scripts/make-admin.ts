/**
 * Promote a GnomePay user to ADMIN (needed for /admin/conflicts).
 *   $env:DATABASE_URL=<prod public>; npx tsx scripts/make-admin.ts <email|discordId|userId>
 */
import { prisma } from "@/lib/db";

async function main() {
  const ident = process.argv[2];
  if (!ident) {
    console.error("usage: tsx scripts/make-admin.ts <email|discordId|userId>");
    process.exit(1);
  }
  const user = await prisma.user.findFirst({
    where: { OR: [{ email: ident }, { discordId: ident }, { id: ident }] },
    select: { id: true, email: true, discordId: true, role: true },
  });
  if (!user) {
    console.error(`no GnomePay user found for "${ident}" (have they signed in to gnomepay.org yet?)`);
    process.exit(1);
  }
  await prisma.user.update({ where: { id: user.id }, data: { role: "ADMIN" } });
  console.log(`promoted ${user.email ?? user.discordId ?? user.id} (was ${user.role}) to ADMIN`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
