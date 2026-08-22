"use server";

import { revalidatePath } from "next/cache";
import { requireWrite } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { resolveUserId } from "@/lib/user-search";
import { rateLimit } from "@/lib/ratelimit";
import { compUnlock, refundPurchase, type RefundKind } from "@/lib/refunds";
import { type AdminActionState } from "@/lib/actions/admin";

/** Refund (and optionally revoke) one purchase: unlock, pass, or subscription charge. */
export async function refundPurchaseAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("refunds");
  if (!rateLimit(`admin-refund:${admin.id}`, 30, 60_000).ok) return { error: "Too many requests - wait a moment." };

  const kind = String(formData.get("kind") ?? "");
  const id = String(formData.get("id") ?? "");
  const revoke = formData.get("revoke") === "on";
  if (!["unlock", "pass", "charge"].includes(kind) || !id) return { error: "Invalid refund request." };

  const out = await refundPurchase({ kind: kind as RefundKind, id, revoke, adminId: admin.id });
  revalidatePath("/admin/refunds");
  return out.ok ? { message: out.message } : { error: out.error };
}

/** Comp a reader a free unlock of one post (paste a post URL or pub/post slugs). */
export async function compUnlockAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("refunds");
  if (!rateLimit(`admin-comp:${admin.id}`, 30, 60_000).ok) return { error: "Too many requests - wait a moment." };

  const identifier = String(formData.get("user") ?? "").trim();
  const userId = await resolveUserId(identifier);
  if (!userId) return { error: "No user matches that name/id." };

  // Accept a full post URL (.../p/<pub>/<post>) or "<pub>/<post>".
  const ref = String(formData.get("post") ?? "").trim();
  const m = ref.match(/(?:\/p\/)?([a-z0-9-]+)\/([a-z0-9-]+)\/?$/i);
  if (!m) return { error: "Paste a post URL or pub-slug/post-slug." };
  const post = await prisma.post.findFirst({
    where: { slug: m[2], publication: { slug: m[1] } },
    select: { id: true },
  });
  if (!post) return { error: "No post matches that reference." };

  const out = await compUnlock({ adminId: admin.id, userId, postId: post.id });
  revalidatePath("/admin/refunds");
  return out.ok ? { message: out.message } : { error: out.error };
}
