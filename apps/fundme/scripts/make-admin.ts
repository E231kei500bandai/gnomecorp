import "dotenv/config";
import { prisma } from "@/lib/db";

/**
 * Grant ADMIN to a user.
 *   npm run make-admin -- <email | discordId | userId | name>
 */
async function main(): Promise<void> {
  const ident = process.argv[2];
  if (!ident) {
    console.error("usage: npm run make-admin -- <email|discordId|userId|name>");
    process.exit(1);
  }
  const user = await prisma.user.findFirst({
    where: { OR: [{ email: ident }, { discordId: ident }, { id: ident }, { name: ident }] },
  });
  if (!user) {
    console.error(`No user matched "${ident}". Sign in once first, then re-run.`);
    process.exit(1);
  }
  await prisma.user.update({ where: { id: user.id }, data: { role: "ADMIN" } });
  console.log(`Granted ADMIN to ${user.name ?? user.email ?? user.id}.`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
