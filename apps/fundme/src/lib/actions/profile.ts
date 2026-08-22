"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { profileSchema } from "@/lib/validation";
import { findColor, findEffect, isUnlocked } from "@/lib/cosmetics";
import { getContributorProfile } from "@/lib/stats";

export interface ProfileState {
  error?: string;
  ok?: boolean;
  message?: string;
}

/** Update display name / bio and equipped cosmetics + leaderboard visibility.
 *  Cosmetic choices are validated server-side against the user's unlocked level
 *  and earned badges, so a crafted POST can't equip something not yet earned. */
export async function updateProfileAction(_prev: ProfileState, formData: FormData): Promise<ProfileState> {
  const user = await requireUser();

  const parsed = profileSchema.safeParse({
    bio: formData.get("bio") || "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Please check the form." };
  const d = parsed.data;

  const nameColor = String(formData.get("nameColor") ?? "").trim();
  const nameEffect = String(formData.get("nameEffect") ?? "").trim();
  const featuredBadge = String(formData.get("featuredBadge") ?? "").trim();
  const hide = formData.get("hideFromLeaderboard") === "on" || formData.get("hideFromLeaderboard") === "true";

  // Validate equips against the user's current standing.
  const profile = await getContributorProfile(user.id);
  const colorOk = !nameColor || nameColor === "default" || isUnlocked(findColor(nameColor), profile.level);
  const effectOk = !nameEffect || nameEffect === "none" || isUnlocked(findEffect(nameEffect), profile.level);
  const badgeOk = !featuredBadge || profile.badges.some((b) => b.id === featuredBadge);
  if (!colorOk || !effectOk || !badgeOk) {
    return { error: "That cosmetic isn't unlocked yet. Pick one you've earned." };
  }

  await prisma.user.update({
    where: { id: user.id },
    data: {
      bio: d.bio?.trim() || null,
      nameColor: nameColor && nameColor !== "default" ? nameColor : null,
      nameEffect: nameEffect && nameEffect !== "none" ? nameEffect : null,
      featuredBadge: featuredBadge || null,
      hideFromLeaderboard: hide,
    },
  });

  revalidatePath("/settings");
  revalidatePath("/dashboard/contributions");
  revalidatePath("/leaderboard");
  return { ok: true, message: "Saved your profile." };
}
