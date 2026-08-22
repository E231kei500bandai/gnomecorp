import "dotenv/config";
import { prisma } from "@/lib/db";

/**
 * Read-only sign-in diagnostic. Given a Discord id, report whether sign-in would
 * succeed or hit the "orphaned discordId" 500 (a User holding the discordId with
 * no matching Account row). Safe to run against production - it never writes.
 *
 *   npx tsx scripts/diag-signin.ts <discordId>
 *   DATABASE_URL=<prod-url> npx tsx scripts/diag-signin.ts 806761511858077707
 */
async function main(): Promise<void> {
  const discordId = process.argv[2];
  if (!discordId) {
    console.error("usage: npx tsx scripts/diag-signin.ts <discordId>");
    process.exit(1);
  }

  const userByDiscordId = await prisma.user.findUnique({
    where: { discordId },
    include: {
      accounts: { select: { provider: true, providerAccountId: true } },
      ledgerAccount: { select: { balance: true } },
      _count: { select: { publications: true, sessions: true } },
    },
  });

  const account = await prisma.account.findUnique({
    where: { provider_providerAccountId: { provider: "discord", providerAccountId: discordId } },
    select: { userId: true },
  });

  console.log(`\n=== sign-in diagnostic for discordId ${discordId} ===`);
  console.log("User holding this discordId:", userByDiscordId ? userByDiscordId.id : "(none)");
  if (userByDiscordId) {
    console.log("  role:", userByDiscordId.role);
    console.log("  discord Account rows:", userByDiscordId.accounts.filter((a) => a.provider === "discord").length);
    console.log("  wallet balance:", userByDiscordId.ledgerAccount?.balance?.toString() ?? "0");
    console.log("  publications:", userByDiscordId._count.publications, " sessions:", userByDiscordId._count.sessions);
  }
  console.log("Discord Account (provider=discord, providerAccountId=discordId) ->", account ? `user ${account.userId}` : "(none)");

  const hasDiscordAccount = !!account;
  let verdict: string;
  if (userByDiscordId && !hasDiscordAccount) {
    verdict =
      "ORPHANED IDENTITY: a User holds this discordId but has NO Discord Account row.\n" +
      "  This is the cause of the post-authorize 500 (the old code tried to create a\n" +
      "  second User and violated the discordId unique index).\n" +
      "  With the adopt-on-login fix deployed, the next sign-in attaches a fresh\n" +
      `  Account to user ${userByDiscordId.id} and signs them into their real account.`;
  } else if (userByDiscordId && hasDiscordAccount) {
    verdict = "HEALTHY: User + Discord Account both present. Sign-in should work (this discordId is not the 500 cause).";
  } else if (!userByDiscordId && hasDiscordAccount) {
    verdict = `INCONSISTENT: Account exists for this discordId but no User holds it (user ${account!.userId}). Inspect that user.`;
  } else {
    verdict = "FRESH: no User and no Account for this discordId. First sign-in will create a new account normally.";
  }
  console.log("\nVERDICT:\n" + verdict + "\n");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
