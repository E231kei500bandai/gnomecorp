"use server";

import { revalidatePath } from "next/cache";
import { requireWrite } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { isMoneyOutPaused } from "@/lib/settings";
import { dispatchPayouts } from "@/lib/ads/payouts";
import { dispatchAdWithdrawals } from "@/lib/ads/withdrawals";
import type { AdminActionState } from "@/components/admin/forms";

/**
 * Admin retry-now for the two ad money-out queues. Both call the SAME idempotent
 * dispatch functions the worker runs on its schedule (frozen idemKeys make a
 * concurrent pass safe); never a raw status write or a fresh Treasury send.
 */

export async function retryPayoutsNow(_prev: AdminActionState, _formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("money");
  if (await isMoneyOutPaused()) return { error: "Money out is paused in settings." };
  try {
    const r = await dispatchPayouts();
    await audit(admin.id, "payout.retry", { ...r });
    revalidatePath("/admin/ads/payouts");
    return { message: `Ran: retried ${r.retried}, sent ${r.sent}, failed ${r.failed}, created ${r.created}.` };
  } catch (err) {
    console.error("[payouts-admin] payout dispatch failed", err);
    return { error: "Dispatch failed partway; reserved rows stay reserved. Check the worker logs." };
  }
}

export async function retryWithdrawalsNow(_prev: AdminActionState, _formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("money");
  if (await isMoneyOutPaused()) return { error: "Money out is paused in settings." };
  try {
    const r = await dispatchAdWithdrawals();
    await audit(admin.id, "withdrawal.retry", { ...r });
    revalidatePath("/admin/ads/payouts");
    return { message: `Ran: retried ${r.retried}, sent ${r.sent}, failed ${r.failed}.` };
  } catch (err) {
    console.error("[payouts-admin] withdrawal dispatch failed", err);
    return { error: "Dispatch failed partway; reserved rows stay reserved. Check the worker logs." };
  }
}
