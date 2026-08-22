"use server";

import { revalidatePath } from "next/cache";
import { requireActiveUser } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { cancelVerification, startVerification, VerificationError } from "@/lib/verification";
import { reuseLinkFromGnomePay } from "@/lib/link-reuse";

export interface LinkActionState {
  error?: string;
}

export async function startLinkAction(_prev: LinkActionState, _formData: FormData): Promise<LinkActionState> {
  const user = await requireActiveUser();
  const rl = rateLimit(`link:${user.id}`, 5, 60_000);
  if (!rl.ok) return { error: "Too many attempts - please wait a moment." };

  try {
    await startVerification(user.id);
  } catch (e) {
    if (e instanceof VerificationError) return { error: e.message };
    throw e;
  }
  revalidatePath("/link");
  return {};
}

export async function cancelLinkAction(_prev: LinkActionState, _formData: FormData): Promise<LinkActionState> {
  const user = await requireActiveUser();
  await cancelVerification(user.id);
  revalidatePath("/link");
  return {};
}

export async function reuseLinkAction(_prev: LinkActionState, _formData: FormData): Promise<LinkActionState> {
  const user = await requireActiveUser();
  const rl = rateLimit(`link:${user.id}`, 5, 60_000);
  if (!rl.ok) return { error: "Too many attempts - please wait a moment." };

  const res = await reuseLinkFromGnomePay(user.id);
  if (!res.ok) return { error: res.error };
  revalidatePath("/link");
  return {};
}
