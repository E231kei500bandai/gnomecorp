"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireActiveUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { audit } from "@/lib/audit";

/**
 * Account lifecycle (Privacy Act posture): unlink Minecraft and delete the
 * account. "Delete" ANONYMIZES: the User row and its ledger history must
 * survive (double-entry postings reference the account; deleting them would
 * break the money books), but every piece of personal data is cleared and all
 * sessions are revoked.
 */

export interface AccountActionState {
  error?: string;
  ok?: boolean;
  message?: string;
}

class DeleteBlockedError extends Error {}

/** Unlink the Minecraft account. The wallet balance stays; deposits stop
 *  attributing and withdrawals need a relink. */
export async function unlinkMinecraftAction(_prev: AccountActionState, _formData: FormData): Promise<AccountActionState> {
  const user = await requireActiveUser();
  const link = await prisma.minecraftLink.findUnique({ where: { userId: user.id }, select: { id: true, playerName: true } });
  if (!link) return { error: "No Minecraft account is linked." };
  await prisma.minecraftLink.delete({ where: { id: link.id } });
  await audit({ actorType: "USER", actorId: user.id, action: "account.mc_unlinked", targetType: "user", targetId: user.id, data: { playerName: link.playerName } });
  revalidatePath("/settings");
  revalidatePath("/link");
  return { ok: true, message: "Unlinked. Relink any account from the Link page." };
}

/** Anything that must be resolved before the account can be deleted: money the
 *  user could never reach again, and standing roles that keep routing money to
 *  them. Returns the blocking reason or null. */
async function deleteBlockReason(db: Prisma.TransactionClient, userId: string): Promise<string | null> {
  const [ownedPubs, wallet, shareMemberships, memberAccounts] = await Promise.all([
    db.publication.count({ where: { ownerId: userId } }),
    db.ledgerAccount.findUnique({ where: { userId }, select: { balance: true } }),
    // A revenue-share membership keeps routing every future sale into a member
    // escrow account this user could never reach again after deletion.
    db.publicationMember.count({ where: { userId, status: "ACTIVE", revenueSharePct: { gt: 0 } } }),
    // Already-accrued member escrow (accounts keyed PUBLICATION:<pub>:<user>).
    db.ledgerAccount.findMany({ where: { key: { endsWith: `:${userId}` } }, select: { balance: true } }),
  ]);
  if (ownedPubs > 0) return "Your account owns publications. Archive them and ask an admin to transfer or remove them first.";
  if (wallet && Number(wallet.balance) > 0) return "Your wallet still holds funds. Withdraw them first.";
  if (shareMemberships > 0) return "You hold a revenue share on a publication's team. Leave the team (or have your share set to 0) first.";
  if (memberAccounts.some((a) => Number(a.balance) > 0)) {
    return "You have unwithdrawn team earnings. Withdraw them from the publication in your Studio first.";
  }
  return null;
}

/** Delete (anonymize) the account. Blocked while money or money-routing roles
 *  would be stranded - those need resolving first, not erasing. */
export async function deleteAccountAction(_prev: AccountActionState, formData: FormData): Promise<AccountActionState> {
  const user = await requireActiveUser();
  const confirmText = String(formData.get("confirm") ?? "").trim().toLowerCase();
  if (confirmText !== "delete") return { error: 'Type "delete" to confirm.' };

  const preErr = await deleteBlockReason(prisma, user.id);
  if (preErr) return { error: preErr };

  try {
    await prisma.$transaction(async (tx) => {
      // Re-check INSIDE the transaction: a deposit or share credit landing
      // between the pre-check and the commit must abort, not strand money.
      const err = await deleteBlockReason(tx, user.id);
      if (err) throw new DeleteBlockedError(err);

      await tx.user.update({
        where: { id: user.id },
        data: {
          name: null,
          displayName: null,
          handle: null,
          bio: null,
          avatarUrl: null,
          image: null,
          email: null,
          discordId: null,
          discordWebhookUrl: null,
          nameColor: null,
          nameEffect: null,
          featuredBadge: null,
          hideFromLeaderboard: true,
        },
      });
      // Revoke every session + OAuth account row; the Discord identity is gone.
      await tx.session.deleteMany({ where: { userId: user.id } });
      await tx.account.deleteMany({ where: { userId: user.id } });
      await tx.minecraftLink.deleteMany({ where: { userId: user.id } });
      // End team roles (zero-share ones passed the guard) so nothing keeps
      // routing to or waiting on a dead account.
      await tx.publicationMember.updateMany({ where: { userId: user.id, status: { not: "REMOVED" } }, data: { status: "REMOVED" } });
      // Stop renewals: the worker would otherwise dun an empty, dead wallet.
      await tx.subscription.updateMany({ where: { subscriberId: user.id, autoRenew: true }, data: { autoRenew: false } });
      // Reader-side lists are personal data; published comments/posts stay (now unattributed).
      await tx.follow.deleteMany({ where: { userId: user.id } });
      await tx.bookmark.deleteMany({ where: { userId: user.id } });
      await tx.notification.deleteMany({ where: { userId: user.id } });
    });
  } catch (e) {
    if (e instanceof DeleteBlockedError) return { error: e.message };
    throw e;
  }
  await audit({ actorType: "USER", actorId: user.id, action: "account.deleted", targetType: "user", targetId: user.id });
  redirect("/");
}
