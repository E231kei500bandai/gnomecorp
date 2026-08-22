"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { requireWrite } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { fromDb } from "@/lib/ads/money";
import type { AdminActionState } from "@/components/admin/forms";

/**
 * Unmatched-deposit resolution. Real player money that ingest could not credit
 * (paid before linking, raced link challenge, ownership conflict) parks in
 * AdUnmatchedDeposit; these actions are the ONLY writers of RESOLVED. Applying a
 * deposit mirrors ingest's creditAdAccount exactly (balance write + DEPOSIT ledger
 * row with balanceAfter) in one transaction with the status flip, so the hourly
 * reconcileAds ledger-sum invariant holds by construction.
 */

type IdentityHit = { id: string; mcName: string | null; discordId: string };

/** Resolve a typed identity reference: identity id, then Discord id, then exact MC name. */
async function resolveIdentityRef(refInput: string): Promise<{ identity: IdentityHit } | { error: string }> {
  const ref = refInput.trim();
  if (!ref) return { error: "Enter an identity id, MC name, or Discord id." };
  const select = { id: true, mcName: true, discordId: true };
  const byId = await prisma.identity.findUnique({ where: { id: ref }, select });
  if (byId) return { identity: byId };
  const byDiscord = await prisma.identity.findUnique({ where: { discordId: ref }, select });
  if (byDiscord) return { identity: byDiscord };
  const byName = await prisma.identity.findMany({
    where: { mcName: { equals: ref, mode: "insensitive" } },
    take: 2,
    select,
  });
  if (byName.length === 1) return { identity: byName[0] };
  if (byName.length > 1) return { error: `More than one identity is named "${ref}". Use the identity id.` };
  return { error: `No identity matches "${ref}".` };
}

/**
 * Credit an OPEN unmatched deposit to an identity's ad account. One transaction:
 * a guarded OPEN->RESOLVED flip (the concurrency gate: a second apply matches zero
 * rows and rolls back), then the credit under the same FOR UPDATE account lock the
 * withdrawal path uses.
 */
export async function applyDepositToIdentity(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("money");
  const depositId = String(formData.get("depositId") ?? "");
  if (!depositId) return { error: "Missing deposit id." };
  const resolved = await resolveIdentityRef(String(formData.get("identity") ?? ""));
  if ("error" in resolved) return { error: resolved.error };
  const identity = resolved.identity;
  const label = identity.mcName ?? identity.discordId;

  let applied: { amount: string; accountId: string } | null = null;
  try {
    applied = await prisma.$transaction(async (tx) => {
      const claimed = await tx.adUnmatchedDeposit.updateMany({
        where: { id: depositId, status: "OPEN" },
        data: {
          status: "RESOLVED",
          resolvedAt: new Date(),
          resolvedBy: admin.id,
          resolution: `applied to identity ${identity.id} (${label})`,
        },
      });
      if (claimed.count === 0) return null;
      const dep = await tx.adUnmatchedDeposit.findUniqueOrThrow({ where: { id: depositId } });
      const amount = fromDb(dep.amount);
      const acct = await tx.adAccount.upsert({ where: { identityId: identity.id }, create: { identityId: identity.id }, update: {} });
      // Serialize with withdrawals + flushSpend (both lock only the ad account).
      await tx.$queryRaw`SELECT id FROM "AdAccount" WHERE id = ${acct.id} FOR UPDATE`;
      const fresh = await tx.adAccount.findUniqueOrThrow({ where: { id: acct.id }, select: { balance: true } });
      const newBal = fromDb(fresh.balance).plus(amount);
      await tx.adAccount.update({ where: { id: acct.id }, data: { balance: newBal.toFixed(2) } });
      await tx.adLedgerEntry.create({
        data: {
          accountId: acct.id,
          kind: "DEPOSIT",
          amount: amount.toFixed(2),
          balanceAfter: newBal.toFixed(2),
          ref: `unmatched:${dep.id}`,
        },
      });
      return { amount: amount.toFixed(2), accountId: acct.id };
    });
  } catch (err) {
    console.error("[deposits-admin] apply failed", depositId, err);
    return { error: "Could not apply the deposit. Nothing was credited." };
  }
  if (!applied) return { error: "That deposit is no longer open." };

  await audit(admin.id, "deposit.resolve", {
    depositId,
    identityId: identity.id,
    accountId: applied.accountId,
    amount: applied.amount,
  });
  revalidatePath("/admin/ads/deposits");
  revalidatePath("/ads");
  return { message: `Credited $${applied.amount} to ${label}.` };
}

/** Close an OPEN deposit without crediting anyone; the money stays in the float as surplus. */
export async function dismissDeposit(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("money");
  const depositId = String(formData.get("depositId") ?? "");
  if (!depositId) return { error: "Missing deposit id." };
  const note = String(formData.get("note") ?? "").trim();
  if (!note) return { error: "Enter a note." };

  const claimed = await prisma.adUnmatchedDeposit.updateMany({
    where: { id: depositId, status: "OPEN" },
    data: {
      status: "RESOLVED",
      resolvedAt: new Date(),
      resolvedBy: admin.id,
      resolution: `dismissed: ${note}`,
    },
  });
  if (claimed.count === 0) return { error: "That deposit is no longer open." };

  await audit(admin.id, "deposit.dismiss", { depositId, note });
  revalidatePath("/admin/ads/deposits");
  return { message: "Dismissed. The money stays in the float." };
}
