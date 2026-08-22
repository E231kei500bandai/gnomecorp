"use server";

import { revalidatePath } from "next/cache";
import { requireWrite } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { LedgerTxnType } from "@/generated/prisma/enums";
import { Decimal, money, toMoneyString, parsePositiveAmount, MoneyError } from "@/lib/money";
import { SINGLETON, getSingletonId, getUserAccountId, postTransaction } from "@/lib/ledger";
import { retryStuckWithdrawals } from "@/lib/withdrawals";
import { resolveUserId } from "@/lib/user-search";
import { retryStuckPayouts } from "@/lib/publication-payouts";
import {
  retryStuckFirmWithdrawals,
  getFirmWithdrawable,
  resolveRecipient,
  withdrawFirm,
  FirmWithdrawalError,
  type FirmWithdrawalResult,
} from "@/lib/firm-withdrawals";
import { rateLimit } from "@/lib/ratelimit";
import { audit } from "@/lib/audit";
import { isPaymentsPaused, PaymentsPausedError } from "@/lib/site-settings";
import { finalizeLink } from "@/lib/verification";
import { type AdminActionState } from "@/lib/actions/admin";

/**
 * Reconcile a parked UNATTRIBUTED deposit by crediting it to a player. Built for
 * link-verification micro-deposits that arrived after their challenge expired
 * (e.g. during a Treasury outage): moves the funds UNATTRIBUTED -> the user's
 * wallet, and when the payer UUID is unlinked + the user is unlinked + a matching
 * lapsed challenge exists (the unique amount proves intent), also completes their
 * link. Otherwise it credits only. Pick the suggested user or paste a user id.
 */
export async function attributeUnattributedAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("deposits");
  if (!rateLimit(`admin-attribute:${admin.id}`, 30, 60_000).ok) return { error: "Too many requests - wait a moment." };
  const postingIdRaw = String(formData.get("postingId") ?? "").trim();
  const identifier = String(formData.get("userId") ?? "").trim();
  if (!postingIdRaw || !identifier) return { error: "Posting and user are both required." };

  let pid: bigint;
  try {
    pid = BigInt(postingIdRaw);
  } catch {
    return { error: "Invalid posting id." };
  }

  const posting = await prisma.processedPosting.findUnique({ where: { postingId: pid } });
  if (!posting || posting.kind !== "UNATTRIBUTED") return { error: "That posting isn't a parked unattributed deposit." };
  if (posting.resolvedAt) return { error: "That deposit is already resolved. Refresh the page." };
  const amount = posting.amount ? money(posting.amount.toString()) : new Decimal(0);
  if (!amount.gt(0)) return { error: "Nothing to credit (zero amount)." };

  const userId = await resolveUserId(identifier);
  if (!userId) return { error: "No user matches that identifier (name / uuid / discord / id)." };

  const uuid = posting.initiatorUuid;

  // Decide whether we can also complete the link: only when the payer UUID is
  // unlinked, the chosen user is unlinked, AND a matching lapsed challenge exists
  // (its unique amount is the proof the user controls that MC account).
  let verificationId: string | null = null;
  let playerName = "";
  if (uuid && posting.amount) {
    const [byUuid, byUser] = await Promise.all([
      prisma.minecraftLink.findUnique({ where: { uuid }, select: { userId: true } }),
      prisma.minecraftLink.findUnique({ where: { userId }, select: { uuid: true } }),
    ]);
    if (!byUuid && !byUser) {
      const v = await prisma.linkVerification.findFirst({
        where: { userId, amount: posting.amount, status: { in: ["PENDING", "EXPIRED"] } },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      });
      if (v) {
        verificationId = v.id;
        try {
          playerName = (await resolveRecipient(uuid)).name?.trim() || uuid.slice(0, 8);
        } catch {
          playerName = uuid.slice(0, 8);
        }
      }
    }
  }

  try {
    await prisma.$transaction(async (tx) => {
      const fresh = await tx.processedPosting.findUnique({ where: { postingId: pid }, select: { resolvedAt: true } });
      if (!fresh || fresh.resolvedAt) throw new Error("RECONCILE_CONFLICT");

      if (verificationId && uuid) {
        await finalizeLink(tx, { verificationId, userId, uuid, playerName, postingId: pid });
      }

      const unattId = await getSingletonId(SINGLETON.UNATTRIBUTED, tx);
      const userAcct = await getUserAccountId(userId, tx);
      await postTransaction(
        {
          type: LedgerTxnType.DEPOSIT,
          memo: `Admin-attributed deposit (posting ${pid})`,
          metadata: { postingId: pid.toString(), uuid, userId, adminId: admin.id },
          postings: [
            { accountId: unattId, amount: amount.negated() },
            { accountId: userAcct, amount },
          ],
        },
        tx,
      );

      await tx.processedPosting.update({ where: { postingId: pid }, data: { resolvedAt: new Date() } });
    });
  } catch (e) {
    if (e instanceof Error && e.message === "RECONCILE_CONFLICT") return { error: "That deposit was just resolved. Refresh." };
    if (e && typeof e === "object" && "code" in e && (e as { code?: string }).code === "P2002") {
      return { error: "That account got linked elsewhere. Refresh; you can still credit without linking." };
    }
    throw e;
  }

  await audit({
    actorType: "ADMIN",
    actorId: admin.id,
    action: "admin.attribute_unattributed",
    targetType: "posting",
    targetId: pid.toString(),
    data: { userId, uuid, amount: toMoneyString(amount), linked: !!verificationId },
  });
  revalidatePath("/admin/deposits");
  revalidatePath("/admin");
  return {
    message: verificationId
      ? `Credited $${toMoneyString(amount)} and linked ${playerName || uuid}.`
      : `Credited $${toMoneyString(amount)} to the user.`,
  };
}

/** Move parked UNATTRIBUTED funds into OPERATING capital. Keeps reconciliation intact. */
export async function sweepUnattributedAction(_prev: AdminActionState, _formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("deposits");
  if (!rateLimit(`admin-sweep:${admin.id}`, 10, 60_000).ok) return { error: "Too many requests - wait a moment." };
  const result = await prisma.$transaction(async (tx) => {
    const unattId = await getSingletonId(SINGLETON.UNATTRIBUTED, tx);
    const operatingId = await getSingletonId(SINGLETON.OPERATING, tx);
    const unatt = await tx.ledgerAccount.findUniqueOrThrow({ where: { id: unattId }, select: { balance: true } });
    const amount = money(unatt.balance.toString());
    if (amount.lte(0)) return { swept: "0.00" };
    await postTransaction(
      {
        type: LedgerTxnType.ADJUSTMENT,
        memo: "Admin sweep UNATTRIBUTED -> OPERATING",
        postings: [
          { accountId: unattId, amount: amount.negated() },
          { accountId: operatingId, amount },
        ],
      },
      tx,
    );
    return { swept: toMoneyString(amount) };
  });
  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.sweep_unattributed", data: result });
  revalidatePath("/admin");
  return { message: `Swept ${result.swept} into operating capital.` };
}

/** Re-attempt all stuck outflows (wallet withdrawals, publication payouts, firm withdrawals). */
export async function retryWithdrawalsAction(_prev: AdminActionState, _formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("withdrawals");
  if (!rateLimit(`admin-retry:${admin.id}`, 10, 60_000).ok) return { error: "Too many requests - wait a moment." };
  if (await isPaymentsPaused()) return { error: "Payments are paused. Resume payments before retrying stuck transfers." };
  const [w, p, f] = await Promise.all([retryStuckWithdrawals(), retryStuckPayouts(), retryStuckFirmWithdrawals()]);
  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.retry_outflows", data: { withdrawals: w, payouts: p, firm: f } });
  revalidatePath("/admin");
  revalidatePath("/admin/withdrawals");
  return { message: `Re-attempted ${w + p + f} stuck transfer(s).` };
}

export interface FirmWithdrawPreview {
  ok: boolean;
  error?: string;
  recipientName?: string;
  recipientUuid?: string;
  amount?: string;
  max?: string;
}

/** Step 1 of a firm withdrawal: resolve the recipient + validate against the cap (no money moves). */
export async function previewFirmWithdrawal(recipient: string, amountInput: string): Promise<FirmWithdrawPreview> {
  await requireWrite("treasury");
  let amount: Decimal;
  try {
    amount = parsePositiveAmount(amountInput);
  } catch (e) {
    return { ok: false, error: e instanceof MoneyError ? e.message : "Invalid amount." };
  }
  try {
    const [recip, w] = await Promise.all([resolveRecipient(recipient), getFirmWithdrawable()]);
    const common = { recipientName: recip.name, recipientUuid: recip.uuid, amount: toMoneyString(amount), max: w.max };
    if (amount.gt(money(w.max))) {
      return { ok: false, error: `Only $${w.max} is withdrawable (fee revenue + operating capital). Wallets and publication escrow aren't firm funds.`, ...common };
    }
    return { ok: true, ...common };
  } catch (e) {
    if (e instanceof FirmWithdrawalError) return { ok: false, error: e.message };
    throw e;
  }
}

export interface FirmWithdrawActionResult {
  ok: boolean;
  error?: string;
  message?: string;
  status?: string;
}

/** Step 2: reserve the firm funds and send the real Treasury transfer. */
export async function firmWithdrawAction(recipient: string, amountInput: string): Promise<FirmWithdrawActionResult> {
  const admin = await requireWrite("treasury");
  if (!rateLimit(`firm-withdraw:${admin.id}`, 8, 60_000).ok) {
    return { ok: false, error: "Too many withdrawals just now - wait a moment and try again." };
  }
  try {
    const result: FirmWithdrawalResult = await withdrawFirm(admin.id, recipient, amountInput);
    revalidatePath("/admin/treasury");
    revalidatePath("/admin");
    if (result.status === "SENT") {
      return { ok: true, status: result.status, message: `Sent $${result.amount} to ${result.recipient} (Treasury txn ${result.dcapiTxnId}).` };
    }
    if (result.status === "NEEDS_RECONCILE") {
      return {
        ok: false,
        status: result.status,
        error: `Send is unconfirmed (${result.error ?? "transient error"}). Check the Treasury before re-sending - do NOT just retry, the transfer may have landed.`,
      };
    }
    return { ok: false, status: result.status, error: result.error ?? "Withdrawal failed and was refunded back to the firm." };
  } catch (e) {
    if (e instanceof FirmWithdrawalError || e instanceof MoneyError || e instanceof PaymentsPausedError) return { ok: false, error: e.message };
    throw e;
  }
}
