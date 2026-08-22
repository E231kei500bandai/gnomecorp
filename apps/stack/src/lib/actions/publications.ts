"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireActiveUser } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { createPublicationSchema, editPublicationSchema, subscriptionTierSchema, passOptionSchema, payoutSchema } from "@/lib/validation";
import { slugify } from "@/lib/publications";
import { requestPublicationPayout, PayoutError } from "@/lib/publication-payouts";
import { getPublicationAccountId, InsufficientFundsError } from "@/lib/ledger";
import { money, toMoneyString } from "@/lib/money";
import { parseCoverPos, serializeCoverPos } from "@/lib/cover";
import { resolveRoleFrom, canManagePublication } from "@/lib/permissions";
import { resolveUserId } from "@/lib/user-search";
import { audit } from "@/lib/audit";
import { notify, notifyMany } from "@/lib/notifications";
import { PaymentsPausedError } from "@/lib/site-settings";
import { isDiscordWebhookUrl, sendPostEmbed } from "@/lib/discord";

/** Select fragment that loads owner + the viewer's membership row in one query. */
const roleSelect = (userId: string) => ({
  ownerId: true,
  slug: true,
  members: { where: { userId }, select: { id: true, role: true, status: true } },
});

function normalizeCoverPos(coverImageUrl: string | null, raw: string | undefined): string | null {
  if (!coverImageUrl) return null;
  return serializeCoverPos(parseCoverPos(raw || null));
}

function checkbox(formData: FormData, name: string): boolean {
  const v = formData.get(name);
  return v === "on" || v === "true";
}

export interface PublicationFormState {
  error?: string;
  ok?: boolean;
  message?: string;
}

async function uniqueSlug(base: string): Promise<string> {
  let slug = base;
  for (let i = 0; i < 6; i++) {
    const exists = await prisma.publication.findUnique({ where: { slug }, select: { id: true } });
    if (!exists) return slug;
    slug = `${base}-${Math.random().toString(36).slice(2, 6)}`;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/** Create a publication (and its escrow ledger account), then redirect to its page. */
export async function createPublicationAction(_prev: PublicationFormState, formData: FormData): Promise<PublicationFormState> {
  const user = await requireActiveUser();
  if (!rateLimit(`pub-create:${user.id}`, 5, 60_000).ok) return { error: "Too many requests - please wait a moment." };

  // Owner's call (2026-06-13, reversing the brief Phase 6D relaxation): a
  // verified Minecraft identity is required BEFORE creating a publication,
  // not just at payout time.
  const link = await prisma.minecraftLink.findUnique({ where: { userId: user.id }, select: { status: true } });
  if (!link || link.status !== "ACTIVE") return { error: "Link your Minecraft account before starting a publication." };

  const parsed = createPublicationSchema.safeParse({
    title: formData.get("title"),
    description: formData.get("description"),
    about: formData.get("about"),
    category: formData.get("category"),
    coverImageUrl: formData.get("coverImageUrl") || "",
    coverPos: formData.get("coverPos") || "",
    logoUrl: formData.get("logoUrl") || "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Please check the form and try again." };
  const d = parsed.data;

  const status = env.requirePublicationApproval() ? "PENDING_REVIEW" : "ACTIVE";
  const slug = await uniqueSlug(slugify(d.title));

  const publication = await prisma.$transaction(async (tx) => {
    const c = await tx.publication.create({
      data: {
        slug,
        ownerId: user.id,
        title: d.title,
        description: d.description,
        about: d.about,
        category: d.category,
        coverImageUrl: d.coverImageUrl || null,
        coverPos: normalizeCoverPos(d.coverImageUrl || null, d.coverPos),
        logoUrl: d.logoUrl || null,
        status,
        subscriptionsEnabled: checkbox(formData, "subscriptionsEnabled"),
        passesEnabled: checkbox(formData, "passesEnabled"),
        perPostEnabled: checkbox(formData, "perPostEnabled"),
      },
      select: { id: true, slug: true },
    });
    await getPublicationAccountId(c.id, tx); // materialize escrow account
    return c;
  });

  await audit({ actorType: "USER", actorId: user.id, action: "publication.created", targetType: "publication", targetId: publication.id, data: { slug, title: d.title, status } });
  revalidatePath("/discover");
  revalidatePath("/dashboard");
  // Land in the editor, not on a $0.00 earnings page: the first thing a new
  // publication needs is a post.
  redirect(`/dashboard/${publication.slug}/write`);
}

/** Edit a publication's details + monetization toggles (owner only). */
export async function editPublicationAction(_prev: PublicationFormState, formData: FormData): Promise<PublicationFormState> {
  const user = await requireActiveUser();
  const publicationId = String(formData.get("publicationId") ?? "");
  const c = await prisma.publication.findUnique({ where: { id: publicationId }, select: roleSelect(user.id) });
  if (!c) return { error: "Publication not found." };
  if (!canManagePublication(resolveRoleFrom({ userId: user.id, ownerId: c.ownerId, siteRole: user.role, member: c.members[0] ?? null })))
    return { error: "You don't have permission to manage this publication." };

  const parsed = editPublicationSchema.safeParse({
    title: formData.get("title"),
    description: formData.get("description"),
    about: formData.get("about"),
    category: formData.get("category"),
    coverImageUrl: formData.get("coverImageUrl") || "",
    coverPos: formData.get("coverPos") || "",
    logoUrl: formData.get("logoUrl") || "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Please check the form." };
  const d = parsed.data;

  await prisma.publication.update({
    where: { id: publicationId },
    data: {
      title: d.title,
      description: d.description,
      about: d.about,
      category: d.category,
      coverImageUrl: d.coverImageUrl || null,
      coverPos: normalizeCoverPos(d.coverImageUrl || null, d.coverPos),
      logoUrl: d.logoUrl || null,
    },
  });
  await audit({ actorType: "USER", actorId: user.id, action: "publication.edited", targetType: "publication", targetId: publicationId });
  revalidatePath(`/p/${c.slug}`);
  revalidatePath("/dashboard");
  return { ok: true, message: "Publication updated." };
}

/** Toggle one monetization option on/off (owner only). Managed inline from the dashboard. */
export async function toggleMonetizationAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const publicationId = String(formData.get("publicationId") ?? "");
  const field = String(formData.get("field") ?? "");
  const enabled = formData.get("enabled") === "true";
  const data: { subscriptionsEnabled?: boolean; passesEnabled?: boolean; perPostEnabled?: boolean } = {};
  if (field === "subscriptionsEnabled") data.subscriptionsEnabled = enabled;
  else if (field === "passesEnabled") data.passesEnabled = enabled;
  else if (field === "perPostEnabled") data.perPostEnabled = enabled;
  else return;
  const pub = await prisma.publication.findUnique({ where: { id: publicationId }, select: roleSelect(user.id) });
  if (!pub || !canManagePublication(resolveRoleFrom({ userId: user.id, ownerId: pub.ownerId, siteRole: user.role, member: pub.members[0] ?? null }))) return;
  await prisma.publication.update({ where: { id: publicationId }, data });
  await audit({ actorType: "USER", actorId: user.id, action: "publication.monetization_toggled", targetType: "publication", targetId: publicationId, data: { field, enabled } });
  revalidatePath(`/dashboard/${pub.slug}`);
  revalidatePath(`/p/${pub.slug}`);
}

/** Pause / resume / archive a publication (owner only). */
export async function publicationStatusAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const publicationId = String(formData.get("publicationId") ?? "");
  const action = String(formData.get("action") ?? "");
  const c = await prisma.publication.findUnique({ where: { id: publicationId }, select: { ...roleSelect(user.id), status: true, title: true } });
  if (!c || !canManagePublication(resolveRoleFrom({ userId: user.id, ownerId: c.ownerId, siteRole: user.role, member: c.members[0] ?? null }))) return;
  if (c.status === "SUSPENDED" || c.status === "PENDING_REVIEW") return; // don't override moderation

  const target = action === "PAUSE" ? "PAUSED" : action === "RESUME" ? "ACTIVE" : action === "ARCHIVE" ? "ARCHIVED" : null;
  if (!target || target === c.status) return;

  // Conditional write = the commit point: a concurrent duplicate submission (or
  // a stale tab) matches zero rows and must not re-fan-out notifications.
  const committed = await prisma.publication.updateMany({
    where: { id: publicationId, status: c.status },
    data: { status: target },
  });
  if (committed.count === 0) return;
  await audit({ actorType: "USER", actorId: user.id, action: `publication.${action.toLowerCase()}`, targetType: "publication", targetId: publicationId });

  // Tell the people with a stake in it. Until now a pause or archive silently
  // stopped renewals and posts with no word to subscribers or followers.
  // Best-effort: the status change is already committed, so a notification
  // failure must not surface as an action error.
  try {
    const notice =
      target === "PAUSED"
        ? { title: `${c.title} is paused`, body: "Posts stay readable. Subscriptions are on hold and won't renew while it's paused." }
        : target === "ARCHIVED"
          ? { title: `${c.title} was archived`, body: "Posts and access you paid for stay readable. Subscriptions won't renew unless it comes back." }
          : c.status === "PAUSED"
            ? { title: `${c.title} is back`, body: "Subscriptions resume their normal renewals." }
            : c.status === "ARCHIVED"
              ? { title: `${c.title} is back`, body: "Subscriptions still in their paid period resume renewing. Cancel from your library if you don't want that." }
              : null;
    if (notice) {
      const [subs, follows] = await Promise.all([
        prisma.subscription.findMany({ where: { publicationId, status: { in: ["ACTIVE", "PAST_DUE"] } }, select: { subscriberId: true } }),
        prisma.follow.findMany({ where: { publicationId }, select: { userId: true } }),
      ]);
      const recipients = [...subs.map((s) => s.subscriberId), ...follows.map((f) => f.userId)].filter((id) => id !== user.id);
      await notifyMany(recipients, { type: "PUBLICATION_STATUS", title: notice.title, body: notice.body, href: `/p/${c.slug}` });
    }
  } catch (e) {
    console.error("publication status notify failed", e);
  }

  revalidatePath(`/p/${c.slug}`);
  revalidatePath("/dashboard");
}

/** Add a subscription tier (owner only). At least one of monthly/weekly price is required. */
export async function addTierAction(_prev: PublicationFormState, formData: FormData): Promise<PublicationFormState> {
  const user = await requireActiveUser();
  const publicationId = String(formData.get("publicationId") ?? "");
  const c = await prisma.publication.findUnique({ where: { id: publicationId }, select: roleSelect(user.id) });
  if (!c) return { error: "Publication not found." };
  if (!canManagePublication(resolveRoleFrom({ userId: user.id, ownerId: c.ownerId, siteRole: user.role, member: c.members[0] ?? null })))
    return { error: "You don't have permission to manage this publication." };

  const parsed = subscriptionTierSchema.safeParse({
    name: formData.get("name"),
    description: formData.get("description"),
    monthlyPrice: formData.get("monthlyPrice") || "",
    weeklyPrice: formData.get("weeklyPrice") || "",
    benefits: formData.get("benefits") || undefined,
    level: formData.get("level") || "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the tier fields." };
  const d = parsed.data;
  const hasMonthly = d.monthlyPrice && d.monthlyPrice !== "";
  const hasWeekly = d.weeklyPrice && d.weeklyPrice !== "";
  if (!hasMonthly && !hasWeekly) return { error: "Set a monthly price, a weekly price, or both." };

  const count = await prisma.subscriptionTier.count({ where: { publicationId } });
  if (count >= 10) return { error: "You've reached the maximum number of tiers." };

  await prisma.subscriptionTier.create({
    data: {
      publicationId,
      name: d.name,
      description: d.description,
      monthlyPrice: hasMonthly ? toMoneyString(money(d.monthlyPrice as string)) : null,
      weeklyPrice: hasWeekly ? toMoneyString(money(d.weeklyPrice as string)) : null,
      benefits: d.benefits?.trim() || null,
      level: d.level && d.level !== "" ? Number(d.level) : count,
      sortOrder: count,
    },
  });
  // Adding a tier implies subscriptions are offered.
  await prisma.publication.update({ where: { id: publicationId }, data: { subscriptionsEnabled: true } });
  await audit({ actorType: "USER", actorId: user.id, action: "publication.tier_added", targetType: "publication", targetId: publicationId });
  revalidatePath(`/p/${c.slug}`);
  revalidatePath("/dashboard");
  return { ok: true, message: "Tier added." };
}

/** Delete a subscription tier (owner only). Refused if subscribers are on it. */
export async function deleteTierAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const tierId = String(formData.get("tierId") ?? "");
  const tier = await prisma.subscriptionTier.findUnique({
    where: { id: tierId },
    select: { publicationId: true, publication: { select: { ownerId: true, slug: true, members: { where: { userId: user.id }, select: { id: true, role: true, status: true } } } } },
  });
  if (!tier) return;
  if (!canManagePublication(resolveRoleFrom({ userId: user.id, ownerId: tier.publication.ownerId, siteRole: user.role, member: tier.publication.members[0] ?? null }))) return;
  const active = await prisma.subscription.count({ where: { tierId, status: { in: ["ACTIVE", "PAST_DUE"] } } });
  if (active > 0) {
    // Don't strand subscribers; just deactivate so it can't be newly chosen.
    await prisma.subscriptionTier.update({ where: { id: tierId }, data: { active: false } });
  } else {
    await prisma.subscriptionTier.delete({ where: { id: tierId } });
  }
  revalidatePath(`/p/${tier.publication.slug}`);
  revalidatePath("/dashboard");
}

/** Add a prepaid pass option (owner only). */
export async function addPassOptionAction(_prev: PublicationFormState, formData: FormData): Promise<PublicationFormState> {
  const user = await requireActiveUser();
  const publicationId = String(formData.get("publicationId") ?? "");
  const c = await prisma.publication.findUnique({ where: { id: publicationId }, select: roleSelect(user.id) });
  if (!c) return { error: "Publication not found." };
  if (!canManagePublication(resolveRoleFrom({ userId: user.id, ownerId: c.ownerId, siteRole: user.role, member: c.members[0] ?? null })))
    return { error: "You don't have permission to manage this publication." };

  const parsed = passOptionSchema.safeParse({
    name: formData.get("name"),
    durationDays: formData.get("durationDays"),
    price: formData.get("price"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the pass fields." };
  const d = parsed.data;
  const days = Number(d.durationDays);
  if (days < 1 || days > 3650) return { error: "Pass length must be between 1 and 3650 days." };

  const count = await prisma.passOption.count({ where: { publicationId } });
  if (count >= 10) return { error: "You've reached the maximum number of passes." };

  await prisma.passOption.create({
    data: { publicationId, name: d.name, durationDays: days, price: toMoneyString(money(d.price)), sortOrder: count },
  });
  await prisma.publication.update({ where: { id: publicationId }, data: { passesEnabled: true } });
  await audit({ actorType: "USER", actorId: user.id, action: "publication.pass_added", targetType: "publication", targetId: publicationId });
  revalidatePath(`/p/${c.slug}`);
  revalidatePath("/dashboard");
  return { ok: true, message: "Pass added." };
}

/** Delete a pass option (owner only). Existing passes stay valid until they expire. */
export async function deletePassOptionAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const optionId = String(formData.get("passOptionId") ?? "");
  const opt = await prisma.passOption.findUnique({
    where: { id: optionId },
    select: { publication: { select: { ownerId: true, slug: true, members: { where: { userId: user.id }, select: { id: true, role: true, status: true } } } } },
  });
  if (!opt) return;
  if (!canManagePublication(resolveRoleFrom({ userId: user.id, ownerId: opt.publication.ownerId, siteRole: user.role, member: opt.publication.members[0] ?? null }))) return;
  await prisma.passOption.update({ where: { id: optionId }, data: { active: false } });
  revalidatePath(`/p/${opt.publication.slug}`);
  revalidatePath("/dashboard");
}

/** Withdraw a publication's escrow earnings to the owner's Minecraft account. */
export async function payoutAction(_prev: PublicationFormState, formData: FormData): Promise<PublicationFormState> {
  const user = await requireActiveUser();
  if (!rateLimit(`payout:${user.id}`, 10, 60_000).ok) return { error: "Too many requests - please wait a moment." };
  const publicationId = String(formData.get("publicationId") ?? "");
  const parsed = payoutSchema.safeParse({ amount: formData.get("amount") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid amount." };

  try {
    const res = await requestPublicationPayout(publicationId, user.id, parsed.data.amount);
    revalidatePath("/dashboard");
    const human =
      res.status === "SENT"
        ? `Sent ${res.amount} to your Minecraft account.`
        : res.status === "FAILED"
          ? `Payout failed${res.error ? `: ${res.error}` : ""}. The funds were returned to your publication.`
          : `Payout of ${res.amount} is processing.`;
    return { ok: res.status !== "FAILED", message: human };
  } catch (e) {
    if (e instanceof InsufficientFundsError) return { error: "That's more than the publication's available balance." };
    if (e instanceof PayoutError) return { error: e.message };
    if (e instanceof PaymentsPausedError) return { error: e.message };
    throw e;
  }
}

/** Save (or clear) the publication's Discord announcement webhook (founder/co-owner). */
export async function setDiscordWebhookAction(_prev: PublicationFormState, formData: FormData): Promise<PublicationFormState> {
  const user = await requireActiveUser();
  const publicationId = String(formData.get("publicationId") ?? "");
  const c = await prisma.publication.findUnique({ where: { id: publicationId }, select: roleSelect(user.id) });
  if (!c || !canManagePublication(resolveRoleFrom({ userId: user.id, ownerId: c.ownerId, siteRole: user.role, member: c.members[0] ?? null })))
    return { error: "You don't have permission to manage this publication." };

  const raw = String(formData.get("webhookUrl") ?? "").trim();
  if (raw && !isDiscordWebhookUrl(raw)) {
    return { error: "That doesn't look like a Discord webhook URL. In your Discord channel: Settings > Integrations > Webhooks > New Webhook > Copy URL." };
  }
  await prisma.publication.update({ where: { id: publicationId }, data: { discordWebhookUrl: raw || null } });
  await audit({ actorType: "USER", actorId: user.id, action: raw ? "publication.webhook_set" : "publication.webhook_cleared", targetType: "publication", targetId: publicationId });
  revalidatePath(`/dashboard/${c.slug}`);
  return { ok: true, message: raw ? "Saved. New posts will be announced to that channel." : "Webhook removed. Posts are no longer announced." };
}

/** Post a test announcement to the saved webhook so the creator can see it land. */
export async function testDiscordWebhookAction(_prev: PublicationFormState, formData: FormData): Promise<PublicationFormState> {
  const user = await requireActiveUser();
  if (!rateLimit(`webhook-test:${user.id}`, 5, 60_000).ok) return { error: "Too many tests - wait a moment." };
  const publicationId = String(formData.get("publicationId") ?? "");
  const c = await prisma.publication.findUnique({
    where: { id: publicationId },
    select: { ...roleSelect(user.id), title: true, discordWebhookUrl: true, logoUrl: true, coverImageUrl: true },
  });
  if (!c || !canManagePublication(resolveRoleFrom({ userId: user.id, ownerId: c.ownerId, siteRole: user.role, member: c.members[0] ?? null })))
    return { error: "You don't have permission to manage this publication." };
  if (!c.discordWebhookUrl) return { error: "Save a webhook URL first." };

  const ok = await sendPostEmbed({
    webhookUrl: c.discordWebhookUrl,
    pubTitle: c.title,
    postTitle: "Test announcement from Gnomestack",
    subtitle: "New posts from this publication will look like this.",
    path: `/p/${c.slug}`,
    coverImageUrl: c.coverImageUrl,
    paid: false,
    test: true,
  });
  return ok
    ? { ok: true, message: "Sent. Check the Discord channel." }
    : { error: "Discord rejected it. Re-copy the webhook URL and save again." };
}

/** Edit a tier in place (founder/co-owner). Existing subscribers keep the price
 *  locked on their subscription; the new price applies to new subscribers and to
 *  plan changes. A level change retargets TIER-gated posts immediately. */
export async function updateTierAction(_prev: PublicationFormState, formData: FormData): Promise<PublicationFormState> {
  const user = await requireActiveUser();
  const tierId = String(formData.get("tierId") ?? "");
  const tier = await prisma.subscriptionTier.findUnique({
    where: { id: tierId },
    select: { publicationId: true, publication: { select: { ownerId: true, slug: true, members: { where: { userId: user.id }, select: { id: true, role: true, status: true } } } } },
  });
  if (!tier) return { error: "Tier not found." };
  if (!canManagePublication(resolveRoleFrom({ userId: user.id, ownerId: tier.publication.ownerId, siteRole: user.role, member: tier.publication.members[0] ?? null })))
    return { error: "You don't have permission to manage this publication." };

  const parsed = subscriptionTierSchema.safeParse({
    name: formData.get("name"),
    description: formData.get("description"),
    monthlyPrice: formData.get("monthlyPrice") || "",
    weeklyPrice: formData.get("weeklyPrice") || "",
    benefits: formData.get("benefits") || undefined,
    level: formData.get("level") || "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the tier fields." };
  const d = parsed.data;
  const hasMonthly = d.monthlyPrice && d.monthlyPrice !== "";
  const hasWeekly = d.weeklyPrice && d.weeklyPrice !== "";
  if (!hasMonthly && !hasWeekly) return { error: "Set a monthly price, a weekly price, or both." };

  await prisma.subscriptionTier.update({
    where: { id: tierId },
    data: {
      name: d.name,
      description: d.description,
      monthlyPrice: hasMonthly ? toMoneyString(money(d.monthlyPrice as string)) : null,
      weeklyPrice: hasWeekly ? toMoneyString(money(d.weeklyPrice as string)) : null,
      benefits: d.benefits?.trim() || null,
      ...(d.level && d.level !== "" ? { level: Number(d.level) } : {}),
    },
  });
  await audit({ actorType: "USER", actorId: user.id, action: "publication.tier_updated", targetType: "publication", targetId: tier.publicationId, data: { tierId } });
  revalidatePath(`/p/${tier.publication.slug}`);
  revalidatePath("/dashboard");
  return { ok: true, message: "Tier updated. Existing subscribers keep their current price." };
}

/** Pin (or unpin, with an empty postId) a published post to the top of the
 *  public page (founder/co-owner). */
export async function setPinnedPostAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const publicationId = String(formData.get("publicationId") ?? "");
  const postId = String(formData.get("postId") ?? "");
  const c = await prisma.publication.findUnique({ where: { id: publicationId }, select: roleSelect(user.id) });
  if (!c || !canManagePublication(resolveRoleFrom({ userId: user.id, ownerId: c.ownerId, siteRole: user.role, member: c.members[0] ?? null }))) return;
  if (postId) {
    const post = await prisma.post.findUnique({ where: { id: postId }, select: { publicationId: true, status: true } });
    if (!post || post.publicationId !== publicationId || post.status !== "PUBLISHED") return;
  }
  await prisma.publication.update({ where: { id: publicationId }, data: { pinnedPostId: postId || null } });
  revalidatePath(`/p/${c.slug}`);
  revalidatePath(`/dashboard/${c.slug}/posts`);
}

/** Comp a reader: grant a free pass for N days (founder/co-owner). This grants
 *  ACCESS - it never moves money and never touches prices. */
export async function compPassAction(_prev: PublicationFormState, formData: FormData): Promise<PublicationFormState> {
  const user = await requireActiveUser();
  if (!rateLimit(`comp:${user.id}`, 10, 60_000).ok) return { error: "Too many requests - please wait a moment." };
  const publicationId = String(formData.get("publicationId") ?? "");
  const identifier = String(formData.get("recipient") ?? "").trim();
  const days = Math.floor(Number(formData.get("days") ?? "0"));
  const c = await prisma.publication.findUnique({ where: { id: publicationId }, select: { ...roleSelect(user.id), title: true } });
  if (!c || !canManagePublication(resolveRoleFrom({ userId: user.id, ownerId: c.ownerId, siteRole: user.role, member: c.members[0] ?? null })))
    return { error: "You don't have permission to manage this publication." };
  if (!identifier) return { error: "Pick a reader to comp." };
  if (!Number.isFinite(days) || days < 1 || days > 365) return { error: "Comp length must be 1 to 365 days." };

  const recipientId = await resolveUserId(identifier, { publicOnly: true });
  if (!recipientId) return { error: "That reader wasn't found. Pick them from the suggestions." };
  const recipient = { id: recipientId };
  if (recipient.id === user.id) return { error: "You already read your own publication." };

  // Extend from an existing unexpired pass so comp days never erase paid days.
  const now = new Date();
  const existing = await prisma.pass.findFirst({
    where: { publicationId, holderId: recipient.id, expiresAt: { gt: now } },
    orderBy: { expiresAt: "desc" },
    select: { expiresAt: true },
  });
  const startsAt = existing ? existing.expiresAt : now;
  await prisma.pass.create({
    data: {
      publicationId,
      holderId: recipient.id,
      amountPaid: "0.00",
      fee: "0.00",
      net: "0.00",
      startedAt: startsAt,
      expiresAt: new Date(startsAt.getTime() + days * 86_400_000),
    },
  });
  await audit({ actorType: "USER", actorId: user.id, action: "publication.comp_pass", targetType: "publication", targetId: publicationId, data: { userId: recipient.id, days } });
  await notify(recipient.id, {
    type: "NEW_SALE",
    title: `You were given ${days} day${days === 1 ? "" : "s"} of ${c.title}`,
    body: "A free pass from the publication's team.",
    href: `/p/${c.slug}`,
  });
  revalidatePath(`/dashboard/${c.slug}/audience`);
  return { ok: true, message: `Granted a free ${days}-day pass.` };
}

/** Toggle paid-readers-only commenting (founder/co-owner). */
export async function setPaidCommentsOnlyAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const publicationId = String(formData.get("publicationId") ?? "");
  const enabled = String(formData.get("enabled") ?? "") === "true";
  const c = await prisma.publication.findUnique({ where: { id: publicationId }, select: roleSelect(user.id) });
  if (!c || !canManagePublication(resolveRoleFrom({ userId: user.id, ownerId: c.ownerId, siteRole: user.role, member: c.members[0] ?? null }))) return;
  await prisma.publication.update({ where: { id: publicationId }, data: { paidCommentsOnly: enabled } });
  await audit({ actorType: "USER", actorId: user.id, action: "publication.paid_comments", targetType: "publication", targetId: publicationId, data: { enabled } });
  revalidatePath(`/p/${c.slug}`);
  revalidatePath(`/dashboard/${c.slug}`);
}
