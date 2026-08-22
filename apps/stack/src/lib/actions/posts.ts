"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireActiveUser } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { prisma } from "@/lib/db";
import { postSchema, commentSchema } from "@/lib/validation";
import { slugifyPost, resolvePostTargetStatus } from "@/lib/posts";
import { money, toMoneyString } from "@/lib/money";
import { parseCoverPos, serializeCoverPos } from "@/lib/cover";
import { resolveRoleFrom, canWritePosts, canPublishDirectly, canEditPost, canManagePublication, canManageMembers, canApprovePosts } from "@/lib/permissions";
import { isSiteAdmin } from "@/lib/rbac";
import { awardXp } from "@/lib/purchases";
import { AUTHOR_XP } from "@/lib/xp";
import { audit } from "@/lib/audit";
import { notify, notifyMany, notifyNewPost, getPublicationManagerIds } from "@/lib/notifications";
import { announcePostPublished } from "@/lib/discord";
import { hasPaidStanding } from "@/lib/access";
import { getSiteSettings } from "@/lib/site-settings";
import { deleteUploadedFile } from "@/lib/uploads";
import { syncPostMedia } from "@/lib/post-media";
import { parsePolls, syncPostPolls } from "@/lib/polls";
import { COMMENT_MEDIA_MAX_PER_COMMENT, kindForMime, type CommentMediaKind } from "@/lib/media";

/** Normalize submitted cover framing: drop it when there's no image, else clamp + compact it. */
function normalizeCoverPos(coverImageUrl: string | null, raw: string | undefined): string | null {
  if (!coverImageUrl) return null;
  return serializeCoverPos(parseCoverPos(raw || null));
}

/** Parse a submitted time to a Date (null if empty/invalid). The editor submits
 *  an ISO instant computed in the CREATOR's browser (a raw datetime-local string
 *  parsed here would be reinterpreted in the server's timezone). */
function parseLocalDateTime(raw: string | undefined): Date | null {
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** A paid post's auto-free time. Null for free posts or when unset. */
function parseFreeAfter(raw: string | undefined, visibility: string): Date | null {
  return visibility === "FREE" ? null : parseLocalDateTime(raw);
}

/** Parse a tags string into a clean, de-duped, capped list. Splits on commas AND
 *  whitespace: writers type "politics news" expecting two tags, and the old
 *  comma-only split silently produced one compound tag. */
function parseTags(raw: string | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of raw.split(/[,\s]+/)) {
    const tag = t.trim().slice(0, 30);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= 6) break;
  }
  return out;
}

/** Loads the viewer's membership row alongside a publication, for capability checks. */
const memberOf = (userId: string) => ({ where: { userId }, select: { id: true, role: true, status: true } });

/**
 * Can a reader actually BUY this paid post? Returns null when at least one purchase
 * route exists (a qualifying active tier, an active pass option, or a per-post
 * unlock price), else an actionable error for the creator. Publishing a paid post
 * nobody can pay for would strand readers on a dead paywall.
 */
async function paidRouteError(
  publicationId: string,
  visibility: string,
  minTierLevel: number | null,
  hasUnlockPrice: boolean,
): Promise<string | null> {
  if (visibility === "FREE") return null;
  const pub = await prisma.publication.findUnique({
    where: { id: publicationId },
    select: {
      subscriptionsEnabled: true,
      passesEnabled: true,
      perPostEnabled: true,
      tiers: { where: { active: true }, select: { level: true } },
      passOptions: { where: { active: true }, select: { id: true }, take: 1 },
    },
  });
  if (!pub) return "Publication not found.";
  const neededLevel = visibility === "TIER" ? (minTierLevel ?? 0) : null;
  const subRoute = pub.subscriptionsEnabled && pub.tiers.some((t) => neededLevel == null || t.level >= neededLevel);
  const passRoute = pub.passesEnabled && pub.passOptions.length > 0;
  const unlockRoute = pub.perPostEnabled && hasUnlockPrice;
  if (subRoute || passRoute || unlockRoute) return null;
  const tierAsk =
    neededLevel != null && neededLevel > 0 ? `a subscription tier at level ${neededLevel} or higher` : "a subscription tier";
  return `Readers have no way to buy this post yet. Before publishing, turn on a monetization option on your publication dashboard (${tierAsk}, or a pass), set a per-post unlock price, or make the post free.`;
}

export interface PostFormState {
  error?: string;
  ok?: boolean;
  message?: string;
  /** On publish, the post URL for the CLIENT to navigate to (see post-editor.tsx).
   *  We return it instead of a server redirect so the just-published post is fetched
   *  fresh - a server redirect can land the author on a stale/empty Router Cache entry. */
  redirect?: string;
  /** After a successful save, the post's new revisedAt (ISO) so the editor can
   *  refresh its stale-write base without a reload. */
  savedRevisedAt?: string;
}

async function uniquePostSlug(publicationId: string, base: string, ignorePostId?: string): Promise<string> {
  let slug = base;
  for (let i = 0; i < 6; i++) {
    const exists = await prisma.post.findUnique({
      where: { publicationId_slug: { publicationId, slug } },
      select: { id: true },
    });
    if (!exists || exists.id === ignorePostId) return slug;
    slug = `${base}-${Math.random().toString(36).slice(2, 6)}`;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/** Resolve the validated post fields (shared by create + edit). */
function parsePost(formData: FormData) {
  return postSchema.safeParse({
    title: formData.get("title"),
    subtitle: formData.get("subtitle") || undefined,
    body: formData.get("body"),
    coverImageUrl: formData.get("coverImageUrl") || "",
    coverPos: formData.get("coverPos") || "",
    visibility: formData.get("visibility") || "FREE",
    minTierLevel: formData.get("minTierLevel") || "",
    unlockPrice: formData.get("unlockPrice") || "",
    freeAfter: formData.get("freeAfter") || undefined,
    scheduledFor: formData.get("scheduledFor") || undefined,
    tags: formData.get("tags") || undefined,
  });
}

/** Create a post under a publication (owner only). Publishes immediately or saves a draft. */
export async function createPostAction(_prev: PostFormState, formData: FormData): Promise<PostFormState> {
  const user = await requireActiveUser();
  if (!rateLimit(`post-create:${user.id}`, 30, 60_000).ok) return { error: "Too many requests - please wait a moment." };

  const publicationId = String(formData.get("publicationId") ?? "");
  const pub = await prisma.publication.findUnique({
    where: { id: publicationId },
    select: { ownerId: true, slug: true, title: true, perPostEnabled: true, members: memberOf(user.id) },
  });
  if (!pub) return { error: "Publication not found." };
  const ctx = resolveRoleFrom({ userId: user.id, ownerId: pub.ownerId, siteRole: user.role, member: pub.members[0] ?? null });
  if (!canWritePosts(ctx)) return { error: "You don't have permission to post to this publication." };

  const parsed = parsePost(formData);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Please check the form." };
  const d = parsed.data;
  const action = String(formData.get("action") ?? "");
  const canPub = canPublishDirectly(ctx);
  const scheduledAt = parseLocalDateTime(d.scheduledFor);
  const wantsSchedule = action === "schedule" && canPub && scheduledAt != null && scheduledAt.getTime() > Date.now();
  // "Schedule" with no usable time used to silently save a draft.
  if (action === "schedule" && !wantsSchedule) return { error: "Pick a future time to schedule." };
  const status = wantsSchedule ? "SCHEDULED" : resolvePostTargetStatus(action, canPub);
  const publishedNow = status === "PUBLISHED";

  const pollsParse = parsePolls(formData.get("polls"));
  if (!pollsParse.ok) return { error: pollsParse.error };

  const slug = await uniquePostSlug(publicationId, slugifyPost(d.title));
  const unlockPrice = pub.perPostEnabled && d.unlockPrice && d.unlockPrice !== "" ? toMoneyString(money(d.unlockPrice)) : null;
  const minTierLevel = d.visibility === "TIER" && d.minTierLevel && d.minTierLevel !== "" ? Number(d.minTierLevel) : null;

  // A paid post must be buyable before it goes (or is scheduled to go) live.
  if ((status === "PUBLISHED" || status === "SCHEDULED") && d.visibility !== "FREE") {
    const routeErr = await paidRouteError(publicationId, d.visibility, minTierLevel, unlockPrice != null);
    if (routeErr) return { error: routeErr };
  }

  const post = await prisma.$transaction(async (tx) => {
    const p = await tx.post.create({
      data: {
        publicationId,
        authorId: user.id,
        slug,
        title: d.title,
        subtitle: d.subtitle?.trim() || null,
        body: d.body,
        coverImageUrl: d.coverImageUrl || null,
        coverPos: normalizeCoverPos(d.coverImageUrl || null, d.coverPos),
        visibility: d.visibility,
        minTierLevel,
        unlockPrice,
        freeAfter: parseFreeAfter(d.freeAfter, d.visibility),
        scheduledFor: wantsSchedule ? scheduledAt : null,
        tags: parseTags(d.tags),
        status,
        publishedAt: publishedNow ? new Date() : null,
      },
      select: { id: true, slug: true },
    });
    if (publishedNow) {
      await tx.publication.update({ where: { id: publicationId }, data: { postCount: { increment: 1 } } });
      await awardXp(tx, user.id, AUTHOR_XP.publishPost);
    }
    return p;
  });

  // Track inline body media (![](/uploads/...)) for moderation + file cleanup.
  await syncPostMedia(post.id, d.body);
  await syncPostPolls(post.id, pollsParse.polls);

  const auditAction = status === "PUBLISHED" ? "post.published" : status === "PENDING_REVIEW" ? "post.submitted" : status === "SCHEDULED" ? "post.scheduled" : "post.drafted";
  await audit({ actorType: "USER", actorId: user.id, action: auditAction, targetType: "post", targetId: post.id });
  if (status === "PENDING_REVIEW") {
    // Reviews sat invisible until an owner happened to open the manage page.
    const managers = (await getPublicationManagerIds(publicationId)).filter((id) => id !== user.id);
    await notifyMany(managers, {
      type: "POST_SUBMITTED",
      title: `Review: "${d.title}"`,
      body: `Submitted to ${pub.title}.`,
      href: `/dashboard/${pub.slug}`,
    });
  }
  revalidatePath(`/p/${pub.slug}`);
  revalidatePath(`/dashboard/${pub.slug}`);
  if (publishedNow) {
    revalidatePath(`/p/${pub.slug}/${post.slug}`);
    await notifyNewPost({ publicationId, publicationTitle: pub.title, postTitle: d.title, href: `/p/${pub.slug}/${post.slug}`, excludeUserId: user.id });
    await announcePostPublished(post.id);
    // Hand the URL to the client to navigate (with a refresh) instead of a server
    // redirect, so the author lands on a freshly-rendered post, not a stale cache hit.
    return { ok: true, redirect: `/p/${pub.slug}/${post.slug}` };
  }
  // Saving a draft (or scheduling) stays in the writing flow: land on the new
  // post's editor, not the manage list the author then has to click back out of.
  redirect(`/dashboard/${pub.slug}/${post.id}/edit?saved=1`);
}

/** Edit a post (owner only). May also publish a draft. */
export async function editPostAction(_prev: PostFormState, formData: FormData): Promise<PostFormState> {
  const user = await requireActiveUser();
  const postId = String(formData.get("postId") ?? "");
  const existing = await prisma.post.findUnique({
    where: { id: postId },
    select: { id: true, slug: true, status: true, authorId: true, publicationId: true, revisedAt: true, publication: { select: { ownerId: true, slug: true, title: true, perPostEnabled: true, members: memberOf(user.id) } } },
  });
  if (!existing) return { error: "Post not found." };
  const ctx = resolveRoleFrom({ userId: user.id, ownerId: existing.publication.ownerId, siteRole: user.role, member: existing.publication.members[0] ?? null });
  if (!canEditPost(existing, ctx)) return { error: "You don't have permission to edit this post." };

  // Stale-write guard: team editing and second tabs are supported workflows, and a
  // silent last-write-wins can erase someone's work on a 100k-char body. The editor
  // submits the revisedAt it loaded; a mismatch means a newer CONTENT save exists
  // (revisedAt moves only on edits - views/likes/comments bump updatedAt, not this).
  const baseRevisedAt = String(formData.get("baseRevisedAt") ?? "");
  if (baseRevisedAt) {
    const base = new Date(baseRevisedAt);
    if (!Number.isNaN(base.getTime()) && base.getTime() !== existing.revisedAt.getTime()) {
      return { error: "This post changed since you opened it. Your text here is kept on this device; copy anything you need, then refresh to load the newer version." };
    }
  }

  const parsed = parsePost(formData);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Please check the form." };
  const d = parsed.data;
  const action = String(formData.get("action") ?? "");
  const canPub = canPublishDirectly(ctx);
  const scheduledAt = parseLocalDateTime(d.scheduledFor);
  const wantsSchedule = action === "schedule" && canPub && scheduledAt != null && scheduledAt.getTime() > Date.now();
  if (action === "schedule" && !wantsSchedule) return { error: "Pick a future time to schedule." };
  const target = resolvePostTargetStatus(action, canPub);
  const willPublish = !wantsSchedule && target === "PUBLISHED" && existing.status !== "PUBLISHED";
  // A live post keeps its status here (use Unpublish to retract); a draft/pending/scheduled
  // post follows the submit button: schedule, publish, submit-for-review, or back to draft.
  const statusUpdate =
    existing.status === "PUBLISHED"
      ? {}
      : wantsSchedule
        ? { status: "SCHEDULED" as const, scheduledFor: scheduledAt, publishedAt: null }
        : target === "PUBLISHED"
          // Publishing retires the draft-preview link: it exists for
          // pre-publication proofreading, and a dormant token would re-arm
          // if the post were later unpublished as a retraction.
          ? { status: "PUBLISHED" as const, publishedAt: new Date(), scheduledFor: null, previewToken: null }
          : target === "PENDING_REVIEW"
            ? { status: "PENDING_REVIEW" as const, scheduledFor: null }
            : { status: "DRAFT" as const, scheduledFor: null };

  const unlockPrice = existing.publication.perPostEnabled && d.unlockPrice && d.unlockPrice !== "" ? toMoneyString(money(d.unlockPrice)) : null;
  const minTierLevel = d.visibility === "TIER" && d.minTierLevel && d.minTierLevel !== "" ? Number(d.minTierLevel) : null;

  const pollsParse = parsePolls(formData.get("polls"));
  if (!pollsParse.ok) return { error: pollsParse.error };

  // A paid post must be buyable while it is (or is about to be) live. This also
  // catches editing a live FREE post into a paid one with no purchase route.
  const finalStatus = existing.status === "PUBLISHED" ? "PUBLISHED" : wantsSchedule ? "SCHEDULED" : target;
  if ((finalStatus === "PUBLISHED" || finalStatus === "SCHEDULED") && d.visibility !== "FREE") {
    const routeErr = await paidRouteError(existing.publicationId, d.visibility, minTierLevel, unlockPrice != null);
    if (routeErr) return { error: routeErr };
  }

  const saved = await prisma.$transaction(async (tx) => {
    const upd = await tx.post.update({
      where: { id: postId },
      data: {
        title: d.title,
        subtitle: d.subtitle?.trim() || null,
        body: d.body,
        coverImageUrl: d.coverImageUrl || null,
        coverPos: normalizeCoverPos(d.coverImageUrl || null, d.coverPos),
        visibility: d.visibility,
        minTierLevel,
        unlockPrice,
        freeAfter: parseFreeAfter(d.freeAfter, d.visibility),
        tags: parseTags(d.tags),
        revisedAt: new Date(),
        ...statusUpdate,
      },
      select: { revisedAt: true },
    });
    if (willPublish) {
      await tx.publication.update({ where: { id: existing.publicationId }, data: { postCount: { increment: 1 } } });
      await awardXp(tx, existing.authorId, AUTHOR_XP.publishPost);
    }
    return upd;
  });

  // Reconcile inline body media: new refs become tracked, removed refs get cleaned up.
  await syncPostMedia(postId, d.body);
  await syncPostPolls(postId, pollsParse.polls);

  await audit({ actorType: "USER", actorId: user.id, action: "post.edited", targetType: "post", targetId: postId });
  revalidatePath(`/p/${existing.publication.slug}/${existing.slug}`);
  revalidatePath(`/dashboard/${existing.publication.slug}`);
  if (willPublish) {
    await notifyNewPost({ publicationId: existing.publicationId, publicationTitle: existing.publication.title, postTitle: d.title, href: `/p/${existing.publication.slug}/${existing.slug}`, excludeUserId: user.id });
    await announcePostPublished(postId);
    // Client navigates with a refresh (see createPostAction) so the post renders fresh.
    return { ok: true, redirect: `/p/${existing.publication.slug}/${existing.slug}` };
  }
  const submitted = !wantsSchedule && target === "PENDING_REVIEW" && existing.status !== "PUBLISHED";
  if (submitted && existing.status !== "PENDING_REVIEW") {
    const managers = (await getPublicationManagerIds(existing.publicationId)).filter((id) => id !== user.id);
    await notifyMany(managers, {
      type: "POST_SUBMITTED",
      title: `Review: "${d.title}"`,
      body: `Submitted to ${existing.publication.title}.`,
      href: `/dashboard/${existing.publication.slug}`,
    });
  }
  const message = wantsSchedule ? "Scheduled to publish." : submitted ? "Submitted for review." : "Post saved.";
  return { ok: true, message, savedRevisedAt: saved.revisedAt.toISOString() };
}

/** Unpublish a post back to a draft (owner only). */
export async function unpublishPostAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const postId = String(formData.get("postId") ?? "");
  const p = await prisma.post.findUnique({ where: { id: postId }, select: { status: true, slug: true, publicationId: true, publication: { select: { ownerId: true, slug: true, members: memberOf(user.id) } } } });
  if (!p || p.status !== "PUBLISHED") return;
  if (!canManagePublication(resolveRoleFrom({ userId: user.id, ownerId: p.publication.ownerId, siteRole: user.role, member: p.publication.members[0] ?? null }))) return;
  await prisma.$transaction(async (tx) => {
    await tx.post.update({ where: { id: postId }, data: { status: "DRAFT" } });
    await tx.publication.updateMany({ where: { id: p.publicationId, postCount: { gt: 0 } }, data: { postCount: { decrement: 1 } } });
  });
  revalidatePath(`/dashboard/${p.publication.slug}`);
  revalidatePath(`/p/${p.publication.slug}/${p.slug}`);
}

/** Delete a post (owner only). Posts readers paid to unlock can't be hard-deleted:
 *  that would erase access people bought. Unpublish hides them instead. */
export async function deletePostAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const postId = String(formData.get("postId") ?? "");
  const p = await prisma.post.findUnique({ where: { id: postId }, select: { status: true, authorId: true, publicationId: true, media: { select: { url: true } }, publication: { select: { ownerId: true, slug: true, members: memberOf(user.id) } } } });
  if (!p) return;
  if (!canEditPost(p, resolveRoleFrom({ userId: user.id, ownerId: p.publication.ownerId, siteRole: user.role, member: p.publication.members[0] ?? null }))) return;
  const paidUnlocks = await prisma.postUnlock.count({ where: { postId } });
  if (paidUnlocks > 0) redirect(`/dashboard/${p.publication.slug}?notice=delete-blocked-unlocks`);
  await prisma.$transaction(async (tx) => {
    await tx.post.delete({ where: { id: postId } });
    if (p.status === "PUBLISHED") await tx.publication.updateMany({ where: { id: p.publicationId, postCount: { gt: 0 } }, data: { postCount: { decrement: 1 } } });
  });
  // PostMedia rows cascade with the post; also unlink the inline files from disk.
  for (const m of p.media) await deleteUploadedFile(m.url);
  await audit({ actorType: "USER", actorId: user.id, action: "post.deleted", targetType: "post", targetId: postId });
  revalidatePath(`/dashboard/${p.publication.slug}`);
  revalidatePath(`/p/${p.publication.slug}`);
  // Deleting from the post page would otherwise leave the reader on a 404; send
  // them to the manage list (a no-op redirect when already there).
  redirect(`/dashboard/${p.publication.slug}`);
}

const COMMENT_MEDIA_URL_RE = /^\/uploads\/[A-Za-z0-9._-]+$/;

interface ParsedCommentMedia {
  url: string;
  type: string;
  kind: CommentMediaKind;
  bytes: number;
}

/** Parse + validate the optional media payload (hidden JSON field) attached to a comment. */
function parseCommentMedia(
  raw: FormDataEntryValue | null,
): { ok: true; media: ParsedCommentMedia[] } | { ok: false; error: string } {
  if (raw == null || raw === "") return { ok: true, media: [] };
  let arr: unknown;
  try {
    arr = JSON.parse(String(raw));
  } catch {
    return { ok: false, error: "Attachments were malformed. Remove them and try again." };
  }
  if (!Array.isArray(arr)) return { ok: false, error: "Attachments were malformed. Remove them and try again." };
  if (arr.length > COMMENT_MEDIA_MAX_PER_COMMENT) {
    return { ok: false, error: `You can attach up to ${COMMENT_MEDIA_MAX_PER_COMMENT} files.` };
  }
  const media: ParsedCommentMedia[] = [];
  for (const item of arr) {
    const rec = (item ?? {}) as Record<string, unknown>;
    const url = typeof rec.url === "string" ? rec.url.trim() : "";
    const type = typeof rec.type === "string" ? rec.type.trim() : "";
    const bytesRaw = typeof rec.bytes === "number" ? rec.bytes : 0;
    const kind = kindForMime(type);
    if (!COMMENT_MEDIA_URL_RE.test(url) || !kind) {
      return { ok: false, error: "An attachment was invalid. Remove it and try again." };
    }
    media.push({ url, type, kind, bytes: Number.isFinite(bytesRaw) && bytesRaw > 0 ? Math.floor(bytesRaw) : 0 });
  }
  return { ok: true, media };
}

/** Post a comment on a post (any signed-in user). Optionally carries image/video attachments. */
export async function commentAction(_prev: PostFormState, formData: FormData): Promise<PostFormState> {
  const user = await requireActiveUser();
  if (!rateLimit(`comment:${user.id}`, 20, 60_000).ok) return { error: "Too many requests - please wait a moment." };

  const postId = String(formData.get("postId") ?? "");
  const parsed = commentSchema.safeParse({ body: formData.get("body"), parentId: formData.get("parentId") || undefined });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Write a comment." };
  const body = (parsed.data.body ?? "").trim();

  const mediaParsed = parseCommentMedia(formData.get("media"));
  if (!mediaParsed.ok) return { error: mediaParsed.error };
  const media = mediaParsed.media;

  if (body.length === 0 && media.length === 0) return { error: "Write a comment or attach a file." };
  if (media.length > 0) {
    const settings = await getSiteSettings();
    if (!(settings?.commentMediaEnabled ?? true)) return { error: "Image and video uploads are turned off right now." };
  }

  const post = await prisma.post.findUnique({
    where: { id: postId },
    select: { status: true, title: true, authorId: true, slug: true, publicationId: true, publication: { select: { slug: true, ownerId: true, paidCommentsOnly: true, members: memberOf(user.id) } } },
  });
  if (!post || post.status !== "PUBLISHED") return { error: "You can't comment on this post." };

  // Creator's choice: paid readers (and the team) only.
  if (post.publication.paidCommentsOnly && !isSiteAdmin(user.role)) {
    const ctx = resolveRoleFrom({ userId: user.id, ownerId: post.publication.ownerId, siteRole: user.role, member: post.publication.members[0] ?? null });
    if (ctx.role === null && !(await hasPaidStanding(user.id, post.publicationId, postId))) {
      return { error: "Comments here are for paid readers (a subscription, pass, or unlock)." };
    }
  }

  await prisma.$transaction(async (tx) => {
    await tx.postComment.create({
      data: {
        postId,
        authorId: user.id,
        body,
        parentId: parsed.data.parentId || null,
        ...(media.length > 0
          ? { media: { create: media.map((m) => ({ url: m.url, type: m.type, kind: m.kind, bytes: m.bytes })) } }
          : {}),
      },
    });
    await tx.post.update({ where: { id: postId }, data: { commentCount: { increment: 1 } } });
    // Author XP for engagement received (never for commenting on your own post).
    if (post.authorId !== user.id) await awardXp(tx, post.authorId, AUTHOR_XP.commentReceived);
  });

  // Notify the post's author, and (for a reply) the parent comment's author. Best-effort.
  const href = `/p/${post.publication.slug}/${post.slug}`;
  const preview = (body || "📎 Sent an attachment").slice(0, 140);
  if (post.authorId !== user.id) {
    await notify(post.authorId, { type: "NEW_COMMENT", title: `New comment on "${post.title}"`, body: preview, href });
  }
  if (parsed.data.parentId) {
    const parent = await prisma.postComment.findUnique({ where: { id: parsed.data.parentId }, select: { authorId: true } });
    if (parent && parent.authorId !== user.id && parent.authorId !== post.authorId) {
      await notify(parent.authorId, { type: "COMMENT_REPLY", title: `New reply on "${post.title}"`, body: preview, href });
    }
  }

  revalidatePath(`/p/${post.publication.slug}/${post.slug}`);
  return { ok: true, message: "Comment posted." };
}

/** Delete a comment (its author, the publication owner, or an admin). */
export async function deleteCommentAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const commentId = String(formData.get("commentId") ?? "");
  const c = await prisma.postComment.findUnique({
    where: { id: commentId },
    select: { authorId: true, postId: true, media: { select: { url: true } }, post: { select: { slug: true, publication: { select: { slug: true, ownerId: true, members: memberOf(user.id) } } } } },
  });
  if (!c) return;
  const ctx = resolveRoleFrom({ userId: user.id, ownerId: c.post.publication.ownerId, siteRole: user.role, member: c.post.publication.members[0] ?? null });
  const allowed = c.authorId === user.id || canManagePublication(ctx) || isSiteAdmin(user.role);
  if (!allowed) return;
  await prisma.$transaction(async (tx) => {
    await tx.postComment.delete({ where: { id: commentId } });
    await tx.post.updateMany({ where: { id: c.postId, commentCount: { gt: 0 } }, data: { commentCount: { decrement: 1 } } });
  });
  // The DB rows cascade with the comment; also unlink the actual files from disk.
  for (const m of c.media) await deleteUploadedFile(m.url);
  revalidatePath(`/p/${c.post.publication.slug}/${c.post.slug}`);
}

/** Create (or rotate) a secret draft-preview link for an unpublished post.
 *  Anyone with the link can read the draft - no team invite required. */
export async function rotatePreviewTokenAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const postId = String(formData.get("postId") ?? "");
  const p = await prisma.post.findUnique({
    where: { id: postId },
    select: { status: true, authorId: true, publication: { select: { ownerId: true, slug: true, members: memberOf(user.id) } } },
  });
  if (!p || p.status === "PUBLISHED") return;
  if (!canEditPost(p, resolveRoleFrom({ userId: user.id, ownerId: p.publication.ownerId, siteRole: user.role, member: p.publication.members[0] ?? null }))) return;
  const token = `pv_${crypto.randomUUID().replaceAll("-", "")}`;
  await prisma.post.update({ where: { id: postId }, data: { previewToken: token } });
  await audit({ actorType: "USER", actorId: user.id, action: "post.preview_link_created", targetType: "post", targetId: postId });
  revalidatePath(`/dashboard/${p.publication.slug}/${postId}/edit`);
}

/** Revoke a draft's preview link. */
export async function clearPreviewTokenAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const postId = String(formData.get("postId") ?? "");
  const p = await prisma.post.findUnique({
    where: { id: postId },
    select: { status: true, authorId: true, publication: { select: { ownerId: true, slug: true, members: memberOf(user.id) } } },
  });
  if (!p) return;
  if (!canEditPost(p, resolveRoleFrom({ userId: user.id, ownerId: p.publication.ownerId, siteRole: user.role, member: p.publication.members[0] ?? null }))) return;
  await prisma.post.update({ where: { id: postId }, data: { previewToken: null } });
  await audit({ actorType: "USER", actorId: user.id, action: "post.preview_link_revoked", targetType: "post", targetId: postId });
  revalidatePath(`/dashboard/${p.publication.slug}/${postId}/edit`);
}

/** Toggle a bookmark on a post (any signed-in user). Powers the library's Saved list. */
export async function toggleBookmarkAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const postId = String(formData.get("postId") ?? "");
  const post = await prisma.post.findUnique({ where: { id: postId }, select: { status: true } });
  if (!post || post.status !== "PUBLISHED") return;

  const existing = await prisma.bookmark.findUnique({ where: { postId_userId: { postId, userId: user.id } }, select: { id: true } });
  if (existing) await prisma.bookmark.delete({ where: { id: existing.id } });
  else await prisma.bookmark.create({ data: { postId, userId: user.id } });
  revalidatePath("/library");
}

/** A reader's reaction to a post: a like (public count), a dislike (creator/admin-only
 *  count), or none. One reaction per user per post - switching is an in-place flip. */
export type Reaction = "like" | "dislike" | "none";

export interface ReactionResult {
  ok: boolean;
  likeCount: number;
  dislikeCount: number;
  reaction: Reaction;
}

/**
 * Set the signed-in user's reaction on a post. Idempotent: the client sends the
 * TARGET state ("like" / "dislike" / "none"), and we move there from whatever the
 * row currently holds, adjusting both denormalized counters atomically. Returns the
 * authoritative counts + resolved reaction so the client reconciles its optimistic
 * state without a full-page refresh (the old toggle did `router.refresh()` on every
 * click, which is what made it feel sluggish).
 */
export async function setPostReactionAction(formData: FormData): Promise<ReactionResult> {
  const user = await requireActiveUser();
  const postId = String(formData.get("postId") ?? "");
  const wanted = String(formData.get("reaction") ?? "none");
  const target: Reaction = wanted === "like" ? "like" : wanted === "dislike" ? "dislike" : "none";

  const post = await prisma.post.findUnique({
    where: { id: postId },
    select: { status: true, likeCount: true, dislikeCount: true, authorId: true },
  });
  if (!post || post.status !== "PUBLISHED") {
    return { ok: false, likeCount: post?.likeCount ?? 0, dislikeCount: post?.dislikeCount ?? 0, reaction: "none" };
  }

  const result = await prisma.$transaction(async (tx) => {
    const existing = await tx.postLike.findUnique({
      where: { postId_userId: { postId, userId: user.id } },
      select: { id: true, value: true },
    });
    const old: Reaction = !existing ? "none" : existing.value === -1 ? "dislike" : "like";
    if (old === target) {
      // A re-send of the current state (double request / stale client). No-op.
      return { likeCount: post.likeCount, dislikeCount: post.dislikeCount, reaction: target };
    }

    // Move the single reaction row to the target state.
    if (target === "none") {
      if (existing) await tx.postLike.delete({ where: { id: existing.id } });
    } else {
      const value = target === "like" ? 1 : -1;
      if (existing) await tx.postLike.update({ where: { id: existing.id }, data: { value } });
      else await tx.postLike.create({ data: { postId, userId: user.id, value } });
    }

    // Apply the counter deltas atomically (increment with a negative = decrement).
    const likeDelta = (target === "like" ? 1 : 0) - (old === "like" ? 1 : 0);
    const dislikeDelta = (target === "dislike" ? 1 : 0) - (old === "dislike" ? 1 : 0);
    const data: { likeCount?: { increment: number }; dislikeCount?: { increment: number } } = {};
    if (likeDelta !== 0) data.likeCount = { increment: likeDelta };
    if (dislikeDelta !== 0) data.dislikeCount = { increment: dislikeDelta };
    const updated = await tx.post.update({ where: { id: postId }, data, select: { likeCount: true, dislikeCount: true } });
    // Author XP when a reader newly likes the post (never a self-like).
    if (likeDelta > 0 && post.authorId !== user.id) await awardXp(tx, post.authorId, AUTHOR_XP.likeReceived);
    return { likeCount: updated.likeCount, dislikeCount: updated.dislikeCount, reaction: target };
  });

  return { ok: true, ...result };
}

/** Approve a pending submission → publish it (founder/co-owner). Mirrors createPostAction's publish side-effects. */
export async function approvePostAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const postId = String(formData.get("postId") ?? "");
  const p = await prisma.post.findUnique({
    where: { id: postId },
    select: { status: true, slug: true, title: true, authorId: true, publicationId: true, visibility: true, minTierLevel: true, unlockPrice: true, publication: { select: { ownerId: true, slug: true, title: true, members: memberOf(user.id) } } },
  });
  if (!p || p.status !== "PENDING_REVIEW") return;
  if (!canApprovePosts(resolveRoleFrom({ userId: user.id, ownerId: p.publication.ownerId, siteRole: user.role, member: p.publication.members[0] ?? null }))) return;

  // Approving publishes, so the same paid-post guard applies as for direct publishing.
  if (p.visibility !== "FREE") {
    const routeErr = await paidRouteError(p.publicationId, p.visibility, p.minTierLevel, p.unlockPrice != null);
    if (routeErr) redirect(`/dashboard/${p.publication.slug}?notice=no-purchase-route`);
  }

  await prisma.$transaction(async (tx) => {
    await tx.post.update({ where: { id: postId }, data: { status: "PUBLISHED", publishedAt: new Date(), previewToken: null } });
    await tx.publication.update({ where: { id: p.publicationId }, data: { postCount: { increment: 1 } } });
    await awardXp(tx, p.authorId, AUTHOR_XP.publishPost);
  });
  await audit({ actorType: "USER", actorId: user.id, action: "post.approved", targetType: "post", targetId: postId });
  const href = `/p/${p.publication.slug}/${p.slug}`;
  await notifyNewPost({ publicationId: p.publicationId, publicationTitle: p.publication.title, postTitle: p.title, href, excludeUserId: p.authorId });
  await announcePostPublished(postId);
  if (p.authorId !== user.id) {
    await notify(p.authorId, { type: "NEW_POST", title: "Your post was published", body: p.title, href });
  }
  revalidatePath(`/p/${p.publication.slug}`);
  revalidatePath(`/p/${p.publication.slug}/${p.slug}`);
  revalidatePath(`/dashboard/${p.publication.slug}`);
}

/** Send a pending submission back to its author as a draft (founder/co-owner),
 *  with an optional note so the author isn't left guessing why. */
export async function rejectPostAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const postId = String(formData.get("postId") ?? "");
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 300);
  const p = await prisma.post.findUnique({
    where: { id: postId },
    select: { status: true, title: true, authorId: true, publication: { select: { ownerId: true, slug: true, title: true, members: memberOf(user.id) } } },
  });
  if (!p || p.status !== "PENDING_REVIEW") return;
  if (!canApprovePosts(resolveRoleFrom({ userId: user.id, ownerId: p.publication.ownerId, siteRole: user.role, member: p.publication.members[0] ?? null }))) return;

  await prisma.post.update({ where: { id: postId }, data: { status: "DRAFT" } });
  await audit({ actorType: "USER", actorId: user.id, action: "post.sent_back", targetType: "post", targetId: postId, data: reason ? { reason } : undefined });
  if (p.authorId !== user.id) {
    await notify(p.authorId, {
      type: "POST_REJECTED",
      title: `Sent back as a draft: "${p.title}"`,
      body: reason || null,
      href: `/dashboard/${p.publication.slug}`,
    });
  }
  revalidatePath(`/dashboard/${p.publication.slug}`);
}

/** Set (or clear) a post's per-member revenue-share OVERRIDE for its direct unlock sales (founder/co-owner). */
export async function setPostOverrideAction(_prev: PostFormState, formData: FormData): Promise<PostFormState> {
  const user = await requireActiveUser();
  const postId = String(formData.get("postId") ?? "");
  const post = await prisma.post.findUnique({
    where: { id: postId },
    select: { publication: { select: { ownerId: true, slug: true, members: memberOf(user.id) } } },
  });
  if (!post) return { error: "Post not found." };
  const ctx = resolveRoleFrom({ userId: user.id, ownerId: post.publication.ownerId, siteRole: user.role, member: post.publication.members[0] ?? null });
  if (!canManageMembers(ctx)) return { error: "You don't have permission to set this post's split." };

  const memberIds = String(formData.get("memberIds") ?? "").split(",").filter(Boolean);
  const entries: { userId: string; pct: number }[] = [];
  for (const uid of memberIds) {
    const raw = String(formData.get(`pct_${uid}`) ?? "").trim();
    if (raw === "") continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 100) return { error: "Each share must be a percentage from 0 to 100." };
    if (n > 0) entries.push({ userId: uid, pct: n });
  }
  const sum = entries.reduce((acc, e) => acc + e.pct, 0);
  if (sum > 100) return { error: `That allocates ${sum.toFixed(2)}%. Keep the total at or below 100%.` };

  await prisma.$transaction(async (tx) => {
    await tx.postRevenueShare.deleteMany({ where: { postId } });
    if (entries.length > 0) {
      await tx.postRevenueShare.createMany({ data: entries.map((e) => ({ postId, userId: e.userId, pct: e.pct.toFixed(2) })) });
    }
  });
  await audit({ actorType: "USER", actorId: user.id, action: "post.override_set", targetType: "post", targetId: postId, data: { entries: entries.length } });
  revalidatePath(`/dashboard/${post.publication.slug}/${postId}/edit`);
  return { ok: true, message: entries.length ? "Per-post split saved." : "Cleared. This post uses the standing split." };
}
