import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { LedgerTxnType } from "@/generated/prisma/enums";
import { parsePositiveAmount, toMoneyString } from "@/lib/money";
import { getUserAccountId, postTransaction } from "@/lib/ledger";
import { audit } from "@/lib/audit";
import { notify } from "@/lib/notifications";
import { resolveUserId } from "@/lib/user-search";

/**
 * Player-to-player balance transfers. This is a purely INTERNAL ledger move
 * (sender USER -> recipient USER): no Treasury transfer happens, so the firm's
 * real balance is unchanged and reconciliation still holds - we're only
 * reassigning who owns what inside the custodial pool. No fee.
 *
 * Recipients are addressed by Minecraft name (we never expose Discord). The
 * ledger locks both accounts and rejects an overdraft, so this can't double-spend.
 */

export class TransferError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "TransferError";
  }
}

export async function sendToPlayer(
  senderId: string,
  recipientNameRaw: string,
  amountInput: string,
): Promise<{ amount: string; recipientName: string }> {
  const amount = parsePositiveAmount(amountInput);
  const recipient = recipientNameRaw.trim();
  if (!recipient) throw new TransferError("NO_RECIPIENT", "Enter the recipient's Minecraft name or UUID.");

  // Resolve the recipient: a picked user id, or a typed Minecraft name / uuid
  // (public identifiers only - transfers never address anyone by Discord).
  const recipientId = await resolveUserId(recipient, { publicOnly: true });
  if (!recipientId) throw new TransferError("NOT_FOUND", `No linked player matches "${recipient}".`);
  if (recipientId === senderId) throw new TransferError("SELF", "You can't send money to yourself.");

  // The recipient must have an ACTIVE Minecraft link (we credit their player wallet).
  const link = await prisma.minecraftLink.findFirst({
    where: { userId: recipientId, status: "ACTIVE" },
    select: { userId: true, playerName: true },
  });
  if (!link) throw new TransferError("NOT_FOUND", "That account has no linked Minecraft player.");

  const senderLink = await prisma.minecraftLink.findUnique({
    where: { userId: senderId },
    select: { playerName: true },
  });
  const senderName = senderLink?.playerName ?? "a player";

  await prisma.$transaction(async (tx) => {
    const senderAcct = await getUserAccountId(senderId, tx);
    const recipientAcct = await getUserAccountId(link.userId, tx);
    await postTransaction(
      {
        type: LedgerTxnType.ADJUSTMENT,
        memo: `Transfer: ${senderName} -> ${link.playerName}`,
        metadata: { transfer: true, fromUserId: senderId, toUserId: link.userId, amount: toMoneyString(amount) },
        postings: [
          { accountId: senderAcct, amount: amount.negated() },
          { accountId: recipientAcct, amount },
        ],
      },
      tx,
    );
  });

  await audit({
    actorType: "USER",
    actorId: senderId,
    action: "transfer.sent",
    targetType: "user",
    targetId: link.userId,
    data: { amount: toMoneyString(amount), to: link.playerName },
  });
  await notify(link.userId, {
    type: "PAYOUT_SENT",
    title: `You received $${toMoneyString(amount)} from ${senderName}`,
    href: "/wallet",
  });

  return { amount: toMoneyString(amount), recipientName: link.playerName };
}
