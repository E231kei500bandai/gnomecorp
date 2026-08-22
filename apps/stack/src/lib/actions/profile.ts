"use server";

import { revalidatePath } from "next/cache";
import { requireActiveUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { rateLimit } from "@/lib/ratelimit";
import { profileSchema } from "@/lib/validation";
import { findColor, findEffect, isUnlocked } from "@/lib/cosmetics";
import { getSupporterProfile } from "@/lib/stats";
import { isDiscordWebhookUrl, sendPostEmbed } from "@/lib/discord";

export interface ProfileState {
  error?: string;
  ok?: boolean;
  message?: string;
}

// 3-20 chars, lowercase letters/digits/hyphens, no leading/trailing hyphen.
// Max 20 also guarantees a handle can never collide with a 25-char cuid.
const HANDLE_RE = /^[a-z0-9][a-z0-9-]{1,18}[a-z0-9]$/;
const RESERVED_HANDLES = new Set([
  "admin", "gnomestack", "gnomecorp", "settings", "signin", "signout", "posts", "post",
  "wallet", "inbox", "library", "dashboard", "about", "terms", "privacy", "leaderboard",
  "notifications", "start", "write", "link", "u", "p", "api", "rss", "search", "help",
  "support", "mod", "moderator", "staff", "official",
]);

/** Update display name / bio and equipped cosmetics + leaderboard visibility.
 *  Cosmetic choices are validated server-side against the user's unlocked level
 *  and earned badges, so a crafted POST can't equip something not yet earned. */
export async function updateProfileAction(_prev: ProfileState, formData: FormData): Promise<ProfileState> {
  const user = await requireActiveUser();

  const parsed = profileSchema.safeParse({
    displayName: formData.get("displayName") || "",
    bio: formData.get("bio") || "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Please check the form." };
  const d = parsed.data;

  // Optional unique @handle (public author URL /u/<handle>).
  const handleRaw = String(formData.get("handle") ?? "").trim().toLowerCase().replace(/^@/, "");
  if (handleRaw) {
    if (!HANDLE_RE.test(handleRaw)) {
      return { error: "Handles are 3-20 characters: lowercase letters, numbers, and hyphens (not at the ends)." };
    }
    if (RESERVED_HANDLES.has(handleRaw)) return { error: "That handle is reserved. Pick another." };
    const taken = await prisma.user.findUnique({ where: { handle: handleRaw }, select: { id: true } });
    if (taken && taken.id !== user.id) return { error: "That handle is taken. Pick another." };
  }

  const nameColor = String(formData.get("nameColor") ?? "").trim();
  const nameEffect = String(formData.get("nameEffect") ?? "").trim();
  const featuredBadge = String(formData.get("featuredBadge") ?? "").trim();
  const hide = formData.get("hideFromLeaderboard") === "on" || formData.get("hideFromLeaderboard") === "true";
  const hideAi = formData.get("hideAiSlop") === "on" || formData.get("hideAiSlop") === "true";
  const stretchy = formData.get("stretchyAvatars") === "on" || formData.get("stretchyAvatars") === "true";

  // Validate equips against the user's current standing.
  const profile = await getSupporterProfile(user.id);
  const colorOk = !nameColor || nameColor === "default" || isUnlocked(findColor(nameColor), profile.level);
  const effectOk = !nameEffect || nameEffect === "none" || isUnlocked(findEffect(nameEffect), profile.level);
  const badgeOk = !featuredBadge || profile.badges.some((b) => b.id === featuredBadge);
  if (!colorOk || !effectOk || !badgeOk) {
    return { error: "That cosmetic isn't unlocked yet. Pick one you've earned." };
  }

  try {
    await prisma.user.update({
      where: { id: user.id },
      data: {
        displayName: d.displayName?.trim() || null,
        bio: d.bio?.trim() || null,
        handle: handleRaw || null,
        nameColor: nameColor && nameColor !== "default" ? nameColor : null,
        nameEffect: nameEffect && nameEffect !== "none" ? nameEffect : null,
        featuredBadge: featuredBadge || null,
        hideFromLeaderboard: hide,
        hideAiSlop: hideAi,
        stretchyAvatars: stretchy,
      },
    });
  } catch (e) {
    // Two users racing the same handle past the pre-check: the unique index
    // wins, the loser gets the same friendly message.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return { error: "That handle is taken. Pick another." };
    }
    throw e;
  }

  revalidatePath("/settings");
  revalidatePath("/library");
  revalidatePath("/leaderboard");
  return { ok: true, message: "Saved your profile." };
}

/** Save (or clear) the reader's personal Discord webhook: new posts from
 *  publications they subscribe to or follow are announced there. */
export async function setReaderWebhookAction(_prev: ProfileState, formData: FormData): Promise<ProfileState> {
  const user = await requireActiveUser();
  const raw = String(formData.get("webhookUrl") ?? "").trim();
  if (raw && !isDiscordWebhookUrl(raw)) {
    return { error: "That doesn't look like a Discord webhook URL. In your Discord channel: Settings > Integrations > Webhooks > New Webhook > Copy URL." };
  }
  await prisma.user.update({ where: { id: user.id }, data: { discordWebhookUrl: raw || null } });
  revalidatePath("/settings");
  return {
    ok: true,
    message: raw ? "Saved. New posts from publications you subscribe to or follow land in that channel." : "Webhook removed.",
  };
}

/** Post a test delivery to the reader's saved webhook so they can see it land. */
export async function testReaderWebhookAction(_prev: ProfileState, _formData: FormData): Promise<ProfileState> {
  const user = await requireActiveUser();
  if (!rateLimit(`webhook-test:${user.id}`, 5, 60_000).ok) return { error: "Too many tests - wait a moment." };
  const row = await prisma.user.findUnique({ where: { id: user.id }, select: { discordWebhookUrl: true } });
  if (!row?.discordWebhookUrl) return { error: "Save a webhook URL first." };

  const ok = await sendPostEmbed({
    webhookUrl: row.discordWebhookUrl,
    pubTitle: "Gnomestack",
    postTitle: "Test delivery from Gnomestack",
    subtitle: "New posts from publications you subscribe to or follow will look like this.",
    path: "/inbox",
    coverImageUrl: null,
    paid: false,
    test: true,
  });
  return ok
    ? { ok: true, message: "Sent. Check the Discord channel." }
    : { error: "Discord rejected it. Re-copy the webhook URL and save again." };
}
