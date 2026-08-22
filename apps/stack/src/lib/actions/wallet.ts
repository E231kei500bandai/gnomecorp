"use server";

import { revalidatePath } from "next/cache";
import { requireActiveUser, getCurrentUser } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { withdrawSchema, transferSchema, firmPayoutSchema } from "@/lib/validation";
import { requestWithdrawal, WithdrawalError } from "@/lib/withdrawals";
import { requestFirmPayout, FirmPayoutError } from "@/lib/firm-payouts";
import { sendToPlayer, TransferError } from "@/lib/transfers";
import { InsufficientFundsError, getUserBalance } from "@/lib/ledger";
import { MoneyError, toMoneyString } from "@/lib/money";
import { PaymentsPausedError } from "@/lib/site-settings";

export interface WithdrawState {
  error?: string;
  ok?: boolean;
  message?: string;
  status?: string;
}

export interface FirmPayoutState {
  error?: string;
  ok?: boolean;
  message?: string;
  status?: string;
}

export interface TransferState {
  error?: string;
  ok?: boolean;
  message?: string;
}

export async function withdrawAction(_prev: WithdrawState, formData: FormData): Promise<WithdrawState> {
  const user = await requireActiveUser();
  const rl = rateLimit(`withdraw:${user.id}`, 10, 60_000);
  if (!rl.ok) return { error: "Too many requests - please wait a moment." };

  const parsed = withdrawSchema.safeParse({ amount: formData.get("amount") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid amount." };

  try {
    const res = await requestWithdrawal(user.id, parsed.data.amount);
    revalidatePath("/", "layout");
    revalidatePath("/wallet");
    const human =
      res.status === "SENT"
        ? `Sent ${res.amount} to your Minecraft account.`
        : res.status === "FAILED"
          ? `Withdrawal failed${res.error ? `: ${res.error}` : ""}. Your balance was refunded.`
          : `Withdrawal of ${res.amount} is processing.`;
    return { ok: res.status !== "FAILED", message: human, status: res.status };
  } catch (e) {
    if (e instanceof InsufficientFundsError) return { error: "Not enough balance for that amount." };
    if (e instanceof WithdrawalError || e instanceof MoneyError || e instanceof PaymentsPausedError) {
      return { error: e.message };
    }
    throw e;
  }
}

/**
 * Pay part of your balance to any firm by name. The firm is existence-checked
 * (to-firm oracle) before any funds move, and the caller must acknowledge the
 * payment is final - we cannot prove who owns the firm, nor reverse/refund it.
 */
export async function firmPayoutAction(_prev: FirmPayoutState, formData: FormData): Promise<FirmPayoutState> {
  const user = await requireActiveUser();
  const rl = rateLimit(`firmpayout:${user.id}`, 8, 60_000);
  if (!rl.ok) return { error: "Too many requests - please wait a moment." };

  const parsed = firmPayoutSchema.safeParse({
    firmName: formData.get("firmName"),
    amount: formData.get("amount"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid payout." };

  const ack = formData.get("ack") === "on";
  if (!ack) {
    return { error: "Please confirm you understand this payment is final and cannot be refunded." };
  }

  try {
    const res = await requestFirmPayout(user.id, parsed.data.firmName, parsed.data.amount, ack);
    revalidatePath("/", "layout");
    revalidatePath("/wallet");
    const human =
      res.status === "SENT"
        ? `Sent ${res.amount} to ${res.toFirm}.`
        : res.status === "FAILED"
          ? `Payout failed${res.error ? `: ${res.error}` : ""}. Your balance was refunded.`
          : `Payout of ${res.amount} to ${res.toFirm} is processing.`;
    return { ok: res.status !== "FAILED", message: human, status: res.status };
  } catch (e) {
    if (e instanceof InsufficientFundsError) return { error: "Not enough balance for that amount." };
    if (e instanceof FirmPayoutError || e instanceof MoneyError || e instanceof PaymentsPausedError) {
      return { error: e.message };
    }
    throw e;
  }
}

/** Send part of your balance to another linked player (internal, instant, free). */
export async function transferAction(_prev: TransferState, formData: FormData): Promise<TransferState> {
  const user = await requireActiveUser();
  if (!rateLimit(`transfer:${user.id}`, 10, 60_000).ok) {
    return { error: "Too many requests - please wait a moment." };
  }
  const parsed = transferSchema.safeParse({
    recipient: formData.get("recipient"),
    amount: formData.get("amount"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid transfer." };
  try {
    const res = await sendToPlayer(user.id, parsed.data.recipient, parsed.data.amount);
    revalidatePath("/wallet");
    revalidatePath("/", "layout");
    return { ok: true, message: `Sent ${res.amount} to ${res.recipientName}.` };
  } catch (e) {
    if (e instanceof InsufficientFundsError) return { error: "Not enough balance for that transfer." };
    if (e instanceof TransferError || e instanceof MoneyError) return { error: e.message };
    throw e;
  }
}

/** Lightweight balance read for the live-updating header chip. */
export async function getMyBalance(): Promise<string> {
  const user = await getCurrentUser();
  if (!user) return "0.00";
  return toMoneyString(await getUserBalance(user.id));
}
