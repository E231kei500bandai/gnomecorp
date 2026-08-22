/**
 * One-off: action an identity conflict from the CLI (same path as the admin UI).
 *   $env:DATABASE_URL=<prod public>; npx tsx scripts/flag-conflict.ts <conflictId> <STATUS> "<note>" <reviewerEmailOrId>
 */
import { prisma } from "@/lib/db";
import { setConflictStatus } from "@/lib/conflicts";
import type { ConflictStatus } from "@/generated/prisma/enums";

async function main() {
  const [conflictId, status, note, reviewer] = process.argv.slice(2);
  if (!conflictId || !status || !reviewer) {
    console.error('usage: tsx scripts/flag-conflict.ts <conflictId> <STATUS> "<note>" <reviewerEmailOrId>');
    process.exit(1);
  }
  const r = await prisma.user.findFirst({
    where: { OR: [{ email: reviewer }, { discordId: reviewer }, { id: reviewer }] },
    select: { id: true },
  });
  if (!r) throw new Error(`reviewer not found: ${reviewer}`);

  await setConflictStatus(conflictId, status as ConflictStatus, note || null, r.id);
  const updated = await prisma.identityConflict.findUnique({
    where: { id: conflictId },
    select: { id: true, status: true, note: true, reviewedBy: true, reviewedAt: true },
  });
  console.log("conflict now:", JSON.stringify(updated));
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
