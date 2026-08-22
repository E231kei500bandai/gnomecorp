"use server";

import { revalidatePath } from "next/cache";
import { requireWrite } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { notify } from "@/lib/notifications";
import { resolveUserId } from "@/lib/user-search";
import type { AdminActionState } from "@/lib/actions/admin";
import type { ModerationStatus } from "@/generated/prisma/enums";

/**
 * Per-post and per-user moderation (Suspend / Ban / Restore). Publications carry
 * their moderation in PublicationStatus, so they're handled by publicationAdminAction
 * in src/lib/actions/admin.ts. The cascade to a user's publications/posts is DERIVED
 * at read time (src/lib/moderation.ts) - nothing is written onto the child rows here.
 */

const ACTION_TO_STATE: Record<string, ModerationStatus | undefined> = {
  SUSPEND: "SUSPENDED",
  BAN: "BANNED",
  RESTORE: "NONE",
};

/** Build the moderation column patch (set who/why on a takedown, clear on restore). */
function modPatch(state: ModerationStatus, adminId: string, reason: string | null) {
  return state === "NONE"
    ? { moderation: state, moderatedById: null, moderationReason: null, moderatedAt: null }
    : { moderation: state, moderatedById: adminId, moderationReason: reason, moderatedAt: new Date() };
}

/** Suspend / ban / restore a single post (gated by the posts write area, matching
 *  the /admin/posts surface and the post-page admin bar). */
export async function postModerationAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("posts");
  const id = String(formData.get("postId") ?? "");
  const action = String(formData.get("action") ?? "");
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 500) || null;
  const state = ACTION_TO_STATE[action];
  if (!state) return { error: "Unknown action." };

  const post = await prisma.post.findUnique({
    where: { id },
    select: { slug: true, title: true, authorId: true, publication: { select: { slug: true } } },
  });
  if (!post) return { error: "Post not found." };

  await prisma.post.update({ where: { id }, data: modPatch(state, admin.id, reason) });
  await audit({
    actorType: "ADMIN",
    actorId: admin.id,
    action: `admin.post_${action.toLowerCase()}`,
    targetType: "post",
    targetId: id,
    data: reason ? { reason } : undefined,
  });

  const verb = state === "BANNED" ? "banned" : state === "SUSPENDED" ? "suspended" : "restored";
  const body =
    state === "NONE"
      ? `Your post "${post.title}" has been restored and is visible again.`
      : `Your post "${post.title}" has been ${verb} by a moderator.${reason ? ` Reason: ${reason}` : ""}`;
  await notify(post.authorId, { type: "MODERATION_ACTION", title: "Moderation update", body, href: `/p/${post.publication.slug}/${post.slug}` });

  revalidatePath("/admin/posts");
  revalidatePath(`/p/${post.publication.slug}/${post.slug}`);
  revalidatePath(`/p/${post.publication.slug}`);
  revalidatePath("/", "layout");
  return { message: `Post ${verb}.` };
}

/** Suspend / ban / restore a user account (gated by the players write area). Refuses
 *  to act on an admin/owner or on yourself. A BAN also kills the target's live
 *  sessions so an already-signed-in account is logged out at once; the sign-in
 *  callback then refuses any re-login. The cascade to their publications/posts is
 *  derived at read time, so nothing else needs writing. */
export async function userModerationAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("players");
  const identifier = String(formData.get("userId") ?? "").trim();
  const action = String(formData.get("action") ?? "");
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 500) || null;
  const state = ACTION_TO_STATE[action];
  if (!state) return { error: "Unknown action." };
  if (!identifier) return { error: "Pick a user first." };

  const userId = await resolveUserId(identifier);
  if (!userId) return { error: "No user matches that identifier (name / uuid / discord / id)." };
  if (userId === admin.id) return { error: "You can't moderate your own account." };

  const target = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (!target) return { error: "User not found." };
  if (target.role === "ADMIN" || target.role === "SUPER_ADMIN") {
    return { error: "Staff accounts can't be suspended here." };
  }

  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: modPatch(state, admin.id, reason) });
    // Force-logout on ban so an already-signed-in account is kicked immediately
    // (the sign-in callback then refuses re-login). Suspension leaves the session;
    // the layout locks them out live on the next request.
    if (state === "BANNED") await tx.session.deleteMany({ where: { userId } });
  });

  await audit({
    actorType: "ADMIN",
    actorId: admin.id,
    action: `admin.user_${action.toLowerCase()}`,
    targetType: "user",
    targetId: userId,
    data: reason ? { reason } : undefined,
  });

  revalidatePath("/admin/players");
  revalidatePath("/", "layout");
  const verb = state === "BANNED" ? "banned" : state === "SUSPENDED" ? "suspended" : "restored";
  return { message: `User ${verb}.` };
}
