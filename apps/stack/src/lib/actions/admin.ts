"use server";

import { revalidatePath } from "next/cache";
import { requireWrite } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { audit } from "@/lib/audit";
import { notify } from "@/lib/notifications";
import { normalizeBgColor } from "@/lib/site-status";
import { deleteUploadedFile } from "@/lib/uploads";
import { isDiscordWebhookUrl, sendPostEmbed } from "@/lib/discord";
import { getAdminWebhookUrl } from "@/lib/site-settings";

export interface AdminActionState {
  error?: string;
  message?: string;
}

/** Singleton SiteSettings fields an action may change (everything except the id and
 *  the updatedBy stamp, which the helper sets). */
type SettingsPatch = Partial<Omit<Prisma.SiteSettingsUncheckedCreateInput, "id" | "updatedById">>;

/** Upsert the singleton SiteSettings row (id=1) with `patch`, stamping updatedBy.
 *  Single source for the create/update pair every settings toggle used to hand-roll. */
async function updateSiteSettings(adminId: string, patch: SettingsPatch): Promise<void> {
  await prisma.siteSettings.upsert({
    where: { id: 1 },
    create: { id: 1, ...patch, updatedById: adminId },
    update: { ...patch, updatedById: adminId },
  });
}

/**
 * Toggle the site-wide shutdown and set the lockout message + background colour.
 * When on, every non-admin visitor is locked out of the public site; admins and
 * the worker/deposit ingestion are unaffected.
 */
export async function setSiteStatusAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("settings");

  const shutdown = formData.get("shutdown") === "on";
  const headline = String(formData.get("headline") ?? "").trim().slice(0, 120);
  const message = String(formData.get("message") ?? "").trim().slice(0, 2000);
  const bgColor = normalizeBgColor(String(formData.get("bgColor") ?? ""));

  await updateSiteSettings(admin.id, { shutdown, headline: headline || null, message: message || null, bgColor });

  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.set_site_status", data: { shutdown, bgColor } });
  revalidatePath("/", "layout");
  return { message: shutdown ? "Site is now shut down for non-admins." : "Site is live for everyone." };
}

/**
 * Toggle "payments paused" mode: blocks Treasury cash-in/out (deposits +
 * withdrawals/payouts) and shows a site-wide banner. Reading, posting, and
 * internal purchases (subscriptions/passes/unlocks) keep working. Independent
 * of the full shutdown switch above.
 */
export async function setPaymentsStatusAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("settings");

  const paymentsPaused = formData.get("paymentsPaused") === "on";
  const paymentsMessage = String(formData.get("paymentsMessage") ?? "").trim().slice(0, 2000);

  await updateSiteSettings(admin.id, { paymentsPaused, paymentsMessage: paymentsMessage || null });

  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.set_payments_status", data: { paymentsPaused } });
  revalidatePath("/", "layout");
  return {
    message: paymentsPaused
      ? "Payments are paused. Deposits and withdrawals are blocked."
      : "Payments are live again.",
  };
}

/**
 * Set the featured media shown at the very top of the public site (an uploaded
 * image or video). `topMediaUrl`/`topMediaType` come from the /api/upload response;
 * the video toggles drive autoplay (muted) + loop. Independent of the other switches.
 */
export async function setTopMediaAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("settings");

  const enabled = formData.get("topMediaEnabled") === "on";
  const url = String(formData.get("topMediaUrl") ?? "").trim() || null;
  const type = String(formData.get("topMediaType") ?? "").trim() || null;
  const alt = String(formData.get("topMediaAlt") ?? "").trim().slice(0, 200) || null;
  const autoplay = formData.get("topMediaAutoplay") === "on";
  const loop = formData.get("topMediaLoop") === "on";

  // Click-through: allow only an internal "/..." path or an http(s) URL (no javascript: etc.).
  const linkRaw = String(formData.get("topMediaLink") ?? "").trim();
  const link = !linkRaw ? null : linkRaw.startsWith("/") || /^https?:\/\//i.test(linkRaw) ? linkRaw.slice(0, 500) : null;

  if (enabled && !url) {
    return { error: "Upload an image or video first, or turn the banner off." };
  }

  await updateSiteSettings(admin.id, {
    topMediaEnabled: enabled,
    topMediaUrl: url,
    topMediaType: type,
    topMediaAlt: alt,
    topMediaLink: link,
    topMediaAutoplay: autoplay,
    topMediaLoop: loop,
  });

  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.set_top_media", data: { enabled, type, hasUrl: !!url } });
  revalidatePath("/", "layout");
  return { message: enabled ? "Featured media is live at the top of the site." : "Featured media saved (hidden for now)." };
}

/** Moderate a publication: feature / suspend / ban / approve (PENDING_REVIEW). */
export async function publicationAdminAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("publications");
  const id = String(formData.get("publicationId") ?? "");
  const action = String(formData.get("action") ?? "");
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 500) || null;
  const c = await prisma.publication.findUnique({ where: { id }, select: { slug: true, title: true, ownerId: true } });
  if (!c) return { error: "Publication not found." };

  // Set/clear the moderation metadata (who/why) alongside the status change.
  const takedown = { moderatedById: admin.id, moderationReason: reason, moderatedAt: new Date() };
  const clearMod = { moderatedById: null, moderationReason: null, moderatedAt: null };

  const data: Prisma.PublicationUpdateInput = {};
  let msg = "";
  let notice: string | null = null; // owner notification when set
  switch (action) {
    case "FEATURE":
      data.featured = true;
      msg = "Featured.";
      break;
    case "UNFEATURE":
      data.featured = false;
      msg = "Unfeatured.";
      break;
    case "AI_FLAG":
      data.aiFlaggedAt = new Date();
      msg = "Tagged the publication as AI slop.";
      break;
    case "AI_UNFLAG":
      data.aiFlaggedAt = null;
      msg = "Removed the AI slop tag.";
      break;
    case "SUSPEND":
      Object.assign(data, { status: "SUSPENDED", ...takedown });
      msg = "Suspended.";
      notice = `Your publication "${c.title}" has been suspended by a moderator.${reason ? ` Reason: ${reason}` : ""}`;
      break;
    case "BAN":
      Object.assign(data, { status: "BANNED", ...takedown });
      msg = "Banned.";
      notice = `Your publication "${c.title}" has been banned by a moderator.${reason ? ` Reason: ${reason}` : ""}`;
      break;
    case "UNSUSPEND":
    case "UNBAN":
    case "APPROVE":
      Object.assign(data, { status: "ACTIVE", ...clearMod });
      msg = action === "APPROVE" ? "Approved & live." : "Restored & live.";
      if (action !== "APPROVE") notice = `Your publication "${c.title}" has been restored and is live again.`;
      break;
    case "UNARCHIVE":
      // The owner archives from their dashboard, but an ARCHIVED publication is then
      // hidden from that dashboard, so only an admin can bring it back. Restores to
      // ACTIVE (the owner can re-pause if they want); symmetric with UNSUSPEND.
      Object.assign(data, { status: "ACTIVE", ...clearMod });
      msg = "Unarchived & live.";
      break;
    default:
      return { error: "Unknown action." };
  }
  await prisma.publication.update({ where: { id }, data });
  await audit({ actorType: "ADMIN", actorId: admin.id, action: `admin.publication_${action.toLowerCase()}`, targetType: "publication", targetId: id, data: reason ? { reason } : undefined });
  if (notice) await notify(c.ownerId, { type: "MODERATION_ACTION", title: "Moderation update", body: notice, href: `/p/${c.slug}` });
  revalidatePath("/admin/publications");
  revalidatePath(`/p/${c.slug}`);
  revalidatePath("/discover");
  revalidatePath("/", "layout");
  return { message: msg };
}

/**
 * Toggle a flag field on a post (AI-slop tag, home-page feature): re-check admin,
 * flip the field, audit, revalidate. Shared skeleton for the post flag actions, kept
 * as a void form action (the controls bind it directly without useActionState).
 */
async function togglePostFlag(
  formData: FormData,
  cfg: { data: (on: boolean) => Prisma.PostUpdateInput; audit: [on: string, off: string]; paths: (pubSlug: string, postSlug: string) => string[] },
): Promise<void> {
  const admin = await requireWrite("publications");
  const id = String(formData.get("postId") ?? "");
  const on = formData.get("flag") === "true";
  const post = await prisma.post.findUnique({ where: { id }, select: { slug: true, publication: { select: { slug: true } } } });
  if (!post) return;
  await prisma.post.update({ where: { id }, data: cfg.data(on) });
  await audit({ actorType: "ADMIN", actorId: admin.id, action: on ? cfg.audit[0] : cfg.audit[1], targetType: "post", targetId: id });
  for (const p of cfg.paths(post.publication.slug, post.slug)) revalidatePath(p);
}

/** Toggle a flag field on a publication (AI-slop tag, home-page feature). See togglePostFlag. */
async function togglePublicationFlag(
  formData: FormData,
  cfg: { data: (on: boolean) => Prisma.PublicationUpdateInput; audit: [on: string, off: string]; paths: (slug: string) => string[] },
): Promise<void> {
  const admin = await requireWrite("publications");
  const id = String(formData.get("publicationId") ?? "");
  const on = formData.get("flag") === "true";
  const pub = await prisma.publication.findUnique({ where: { id }, select: { slug: true } });
  if (!pub) return;
  await prisma.publication.update({ where: { id }, data: cfg.data(on) });
  await audit({ actorType: "ADMIN", actorId: admin.id, action: on ? cfg.audit[0] : cfg.audit[1], targetType: "publication", targetId: id });
  for (const p of cfg.paths(pub.slug)) revalidatePath(p);
}

/** Tag or untag a single post with the "AI slop" badge (admin only). */
export async function setPostAiFlagAction(formData: FormData): Promise<void> {
  await togglePostFlag(formData, {
    data: (on) => ({ aiFlaggedAt: on ? new Date() : null }),
    audit: ["admin.post_ai_flagged", "admin.post_ai_unflagged"],
    paths: (pub, post) => [`/p/${pub}/${post}`, `/p/${pub}`],
  });
}

/** Tag or untag a whole publication with the "AI slop" badge (admin only). Cascades to all its posts. */
export async function setPublicationAiFlagAction(formData: FormData): Promise<void> {
  await togglePublicationFlag(formData, {
    data: (on) => ({ aiFlaggedAt: on ? new Date() : null }),
    audit: ["admin.publication_ai_flagged", "admin.publication_ai_unflagged"],
    paths: (slug) => [`/p/${slug}`, "/discover", "/admin/publications"],
  });
}

/** Feature or unfeature a single post for the home-page spotlight (admin only). */
export async function setPostFeaturedAction(formData: FormData): Promise<void> {
  await togglePostFlag(formData, {
    data: (on) => ({ featuredAt: on ? new Date() : null }),
    audit: ["admin.post_featured", "admin.post_unfeatured"],
    paths: (pub, post) => [`/p/${pub}/${post}`, "/"],
  });
}

/** Feature or unfeature a publication for the home-page spotlight (admin only). */
export async function setPublicationFeaturedAction(formData: FormData): Promise<void> {
  await togglePublicationFlag(formData, {
    data: (on) => ({ featured: on }),
    audit: ["admin.publication_featured", "admin.publication_unfeatured"],
    paths: (slug) => [`/p/${slug}`, "/", "/admin/publications"],
  });
}

// ---- Comment media moderation ----------------------------------------------

/**
 * Remove a single comment attachment: hide it from the public read model
 * (soft-remove via removedAt) and unlink the file from disk. The row is kept for
 * the moderation history (status=removed); the file is actually gone.
 */
export async function removeCommentMediaAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("media");
  const id = String(formData.get("mediaId") ?? "");
  const m = await prisma.commentMedia.findUnique({
    where: { id },
    select: { url: true, removedAt: true, comment: { select: { post: { select: { slug: true, publication: { select: { slug: true } } } } } } },
  });
  if (!m) return { error: "Attachment not found." };
  if (m.removedAt) return { message: "Already removed." };

  await prisma.commentMedia.update({ where: { id }, data: { removedAt: new Date(), removedById: admin.id } });
  await deleteUploadedFile(m.url);
  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.comment_media_remove", targetType: "comment_media", targetId: id, data: { url: m.url } });
  revalidatePath("/admin/comment-media");
  revalidatePath(`/p/${m.comment.post.publication.slug}/${m.comment.post.slug}`);
  return { message: "Attachment removed." };
}

/** Delete a whole comment (text + all its attachments) from the moderation surface. */
export async function deleteCommentAdminAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("media");
  const id = String(formData.get("commentId") ?? "");
  const c = await prisma.postComment.findUnique({
    where: { id },
    select: { postId: true, media: { select: { url: true } }, post: { select: { slug: true, publication: { select: { slug: true } } } } },
  });
  if (!c) return { error: "Comment not found." };

  await prisma.$transaction(async (tx) => {
    await tx.postComment.delete({ where: { id } });
    await tx.post.updateMany({ where: { id: c.postId, commentCount: { gt: 0 } }, data: { commentCount: { decrement: 1 } } });
  });
  for (const m of c.media) await deleteUploadedFile(m.url);
  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.comment_delete", targetType: "comment", targetId: id, data: { attachments: c.media.length } });
  revalidatePath("/admin/comment-media");
  revalidatePath(`/p/${c.post.publication.slug}/${c.post.slug}`);
  return { message: "Comment deleted." };
}

/** Toggle the global kill switch for user image/video uploads on comments. */
export async function setCommentMediaEnabledAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("settings");
  const enabled = formData.get("commentMediaEnabled") === "on";
  await updateSiteSettings(admin.id, { commentMediaEnabled: enabled });
  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.set_comment_media", data: { enabled } });
  revalidatePath("/", "layout");
  revalidatePath("/admin/comment-media");
  return { message: enabled ? "Comment image/video uploads are on." : "Comment image/video uploads are off." };
}

// ---- Post media moderation -------------------------------------------------

/**
 * Remove a single inline post-media item: soft-remove (removedAt) so the renderer
 * shows a placeholder in place of it without touching the author's body, and
 * unlink the file from disk. The row is kept for history; it stays removed across
 * the author's edits as long as the body still references it.
 */
export async function removePostMediaAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("media");
  const id = String(formData.get("mediaId") ?? "");
  const m = await prisma.postMedia.findUnique({
    where: { id },
    select: { url: true, removedAt: true, post: { select: { slug: true, publication: { select: { slug: true } } } } },
  });
  if (!m) return { error: "Media not found." };
  if (m.removedAt) return { message: "Already removed." };

  await prisma.postMedia.update({ where: { id }, data: { removedAt: new Date(), removedById: admin.id } });
  await deleteUploadedFile(m.url);
  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.post_media_remove", targetType: "post_media", targetId: id, data: { url: m.url } });
  revalidatePath("/admin/post-media");
  revalidatePath(`/p/${m.post.publication.slug}/${m.post.slug}`);
  return { message: "Media removed." };
}

/** Toggle the global kill switch for inline image/video uploads in post bodies. */
export async function setPostMediaEnabledAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("settings");
  const enabled = formData.get("postMediaEnabled") === "on";
  await updateSiteSettings(admin.id, { postMediaEnabled: enabled });
  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.set_post_media", data: { enabled } });
  revalidatePath("/", "layout");
  revalidatePath("/admin/post-media");
  return { message: enabled ? "Inline post uploads are on." : "Inline post uploads are off." };
}

// ---- Awards moderation -----------------------------------------------------

/**
 * Soft-remove a reader award: hide it from the public read models and decrement the
 * post counters. This is content moderation, not a refund: the money already sat in
 * the author's escrow and stays there, and the ledger posting is never deleted. Use
 * the refund path (PostAward.refundedAt) if money ever needs reversing.
 */
export async function removeAwardAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("media");
  const id = String(formData.get("awardId") ?? "");
  const a = await prisma.postAward.findUnique({
    where: { id },
    select: { removedAt: true, net: true, post: { select: { id: true, slug: true, publication: { select: { slug: true } } } } },
  });
  if (!a) return { error: "Award not found." };
  if (a.removedAt) return { message: "Already removed." };

  // Guarded flip: only the request that actually moves removedAt from null decrements
  // the counters, so two concurrent removals cannot double-decrement (the outer check
  // above is just a fast path; updateMany's where clause is the authoritative guard).
  const removed = await prisma.$transaction(async (tx) => {
    const res = await tx.postAward.updateMany({
      where: { id, removedAt: null },
      data: { removedAt: new Date(), removedById: admin.id },
    });
    if (res.count === 0) return false;
    await tx.post.update({
      where: { id: a.post.id },
      data: { awardCount: { decrement: 1 }, awardNetTotal: { decrement: a.net } },
    });
    return true;
  });
  if (!removed) return { message: "Already removed." };

  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.award_remove", targetType: "post_award", targetId: id });
  revalidatePath("/admin/awards");
  revalidatePath(`/p/${a.post.publication.slug}/${a.post.slug}`);
  return { message: "Award removed." };
}

/** Toggle the global kill switch for reader awards/tips on posts. */
export async function setAwardsEnabledAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("settings");
  const enabled = formData.get("awardsEnabled") === "on";
  await updateSiteSettings(admin.id, { awardsEnabled: enabled });
  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.set_awards", data: { enabled } });
  revalidatePath("/", "layout");
  revalidatePath("/admin/awards");
  return { message: enabled ? "Reader awards are on." : "Reader awards are off." };
}

/**
 * Set (or clear) the DemocracyCraft news webhook - the Discord webhook posts are
 * pushed to from a post's admin moderation row, which relays them into the server's
 * #news channel. Validated as a Discord webhook URL; blank clears it (the action
 * then falls back to ADMIN_DISCORD_WEBHOOK_URL).
 */
export async function setAdminWebhookAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("settings");
  const url = String(formData.get("adminWebhookUrl") ?? "").trim();
  if (url && !isDiscordWebhookUrl(url)) {
    return { error: "That is not a valid Discord webhook URL." };
  }
  await updateSiteSettings(admin.id, { adminWebhookUrl: url || null });
  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.set_admin_webhook", data: { set: !!url } });
  return { message: url ? "News webhook saved." : "News webhook cleared." };
}

/**
 * Push a single post to the news webhook as a rich embed (the same embed used for
 * publication/reader webhooks), which relays it into DemocracyCraft's #news channel.
 * Best-effort send; reports whether Discord accepted it. Admin-gated like the other
 * per-post moderation controls.
 */
export async function sendPostToWebhookAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("publications");
  const id = String(formData.get("postId") ?? "");

  const webhookUrl = await getAdminWebhookUrl();
  if (!webhookUrl) return { error: "Set a news webhook in Site control first." };

  const post = await prisma.post.findUnique({
    where: { id },
    select: {
      title: true,
      subtitle: true,
      slug: true,
      visibility: true,
      coverImageUrl: true,
      publication: { select: { slug: true, title: true } },
    },
  });
  if (!post) return { error: "Post not found." };

  const ok = await sendPostEmbed({
    webhookUrl,
    pubTitle: post.publication.title,
    postTitle: post.title,
    subtitle: post.subtitle,
    path: `/p/${post.publication.slug}/${post.slug}`,
    coverImageUrl: post.coverImageUrl,
    paid: post.visibility !== "FREE",
  });

  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.post_send_webhook", targetType: "post", targetId: id, data: { ok } });
  return ok ? { message: "Sent to #news." } : { error: "The news webhook rejected the send. Check the URL in Site control." };
}
