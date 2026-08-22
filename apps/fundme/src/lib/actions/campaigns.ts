"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { createCampaignSchema, editCampaignSchema, campaignUpdateSchema, payoutSchema, rewardTierSchema } from "@/lib/validation";
import { slugify } from "@/lib/campaigns";
import { resolveRecipient, FirmWithdrawalError } from "@/lib/firm-withdrawals";
import { requestCampaignPayout, PayoutError } from "@/lib/campaign-payouts";
import { getCampaignAccountId, InsufficientFundsError } from "@/lib/ledger";
import { money, toMoneyString } from "@/lib/money";
import { parseCoverPos, serializeCoverPos } from "@/lib/cover";
import { audit } from "@/lib/audit";
import { PaymentsPausedError } from "@/lib/site-settings";

/** Normalize the cover framing from the form: clamp it, and drop it when there's no image. */
function normalizeCoverPos(coverImageUrl: string | null, raw: string | undefined): string | null {
  if (!coverImageUrl) return null;
  return serializeCoverPos(parseCoverPos(raw || null));
}

/** Raw submitted field values, echoed back on error so the form can repopulate
 *  itself (React 19 resets uncontrolled `<form action>` fields after a submit). */
export interface CampaignFormValues {
  title?: string;
  summary?: string;
  story?: string;
  category?: string;
  goalAmount?: string;
  deadline?: string;
  beneficiaryType?: string;
  beneficiaryName?: string;
  coverImageUrl?: string;
  coverPos?: string;
}

export interface CampaignFormState {
  error?: string;
  ok?: boolean;
  message?: string;
  values?: CampaignFormValues;
}

async function uniqueSlug(base: string): Promise<string> {
  let slug = base;
  for (let i = 0; i < 6; i++) {
    const exists = await prisma.campaign.findUnique({ where: { slug }, select: { id: true } });
    if (!exists) return slug;
    slug = `${base}-${Math.random().toString(36).slice(2, 6)}`;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/** Create a campaign (and its escrow ledger account), then redirect to its page. */
export async function createCampaignAction(_prev: CampaignFormState, formData: FormData): Promise<CampaignFormState> {
  const user = await requireUser();
  const values: CampaignFormValues = {
    title: String(formData.get("title") ?? ""),
    summary: String(formData.get("summary") ?? ""),
    story: String(formData.get("story") ?? ""),
    category: String(formData.get("category") ?? ""),
    goalAmount: String(formData.get("goalAmount") ?? ""),
    deadline: String(formData.get("deadline") ?? ""),
    beneficiaryType: String(formData.get("beneficiaryType") ?? "SELF"),
    beneficiaryName: String(formData.get("beneficiaryName") ?? ""),
    coverImageUrl: String(formData.get("coverImageUrl") ?? ""),
    coverPos: String(formData.get("coverPos") ?? ""),
  };
  if (!rateLimit(`campaign-create:${user.id}`, 5, 60_000).ok) {
    return { error: "Too many requests. Please wait a moment.", values };
  }

  const link = await prisma.minecraftLink.findUnique({
    where: { userId: user.id },
    select: { uuid: true, playerName: true, status: true },
  });
  if (!link || link.status !== "ACTIVE") {
    return { error: "Link your Minecraft account before starting a campaign.", values };
  }

  const parsed = createCampaignSchema.safeParse({
    title: formData.get("title"),
    summary: formData.get("summary"),
    story: formData.get("story"),
    category: formData.get("category"),
    goalAmount: formData.get("goalAmount") || "",
    deadline: formData.get("deadline") || "",
    coverImageUrl: formData.get("coverImageUrl") || "",
    coverPos: formData.get("coverPos") || "",
    beneficiaryType: formData.get("beneficiaryType") || "SELF",
    beneficiaryName: formData.get("beneficiaryName") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Please check the form and try again.", values };
  const d = parsed.data;

  // Resolve the payout destination.
  let payoutUuid = link.uuid;
  let payoutName: string | null = link.playerName;
  if (d.beneficiaryType === "OTHER") {
    if (!d.beneficiaryName?.trim()) return { error: "Enter the Minecraft name of who you're raising for.", values };
    try {
      const r = await resolveRecipient(d.beneficiaryName.trim());
      payoutUuid = r.uuid;
      payoutName = r.name;
    } catch (e) {
      return { error: e instanceof FirmWithdrawalError ? e.message : "Could not find that Minecraft player.", values };
    }
  }

  const goalAmount = d.goalAmount && d.goalAmount !== "" ? toMoneyString(money(d.goalAmount)) : null;
  const deadline = d.deadline && d.deadline !== "" ? new Date(`${d.deadline}T23:59:59.000Z`) : null;
  if (deadline && deadline.getTime() < Date.now()) return { error: "The end date must be in the future.", values };
  const status = env.requireCampaignApproval() ? "PENDING_REVIEW" : "ACTIVE";
  const slug = await uniqueSlug(slugify(d.title));

  const campaign = await prisma.$transaction(async (tx) => {
    const c = await tx.campaign.create({
      data: {
        slug,
        ownerId: user.id,
        title: d.title,
        summary: d.summary,
        story: d.story,
        category: d.category,
        coverImageUrl: d.coverImageUrl || null,
        coverPos: normalizeCoverPos(d.coverImageUrl || null, d.coverPos),
        goalAmount,
        deadline,
        status,
        beneficiaryType: d.beneficiaryType,
        payoutUuid,
        payoutName,
      },
      select: { id: true, slug: true },
    });
    // Materialize the escrow ledger account up front.
    await getCampaignAccountId(c.id, tx);
    return c;
  });

  await audit({
    actorType: "USER",
    actorId: user.id,
    action: "campaign.created",
    targetType: "campaign",
    targetId: campaign.id,
    data: { slug, title: d.title, status },
  });
  revalidatePath("/");
  revalidatePath("/dashboard");
  redirect(`/c/${campaign.slug}`);
}

/** Edit a campaign's story/details (owner only). */
export async function editCampaignAction(_prev: CampaignFormState, formData: FormData): Promise<CampaignFormState> {
  const user = await requireUser();
  const campaignId = String(formData.get("campaignId") ?? "");
  const values: CampaignFormValues = {
    title: String(formData.get("title") ?? ""),
    summary: String(formData.get("summary") ?? ""),
    story: String(formData.get("story") ?? ""),
    category: String(formData.get("category") ?? ""),
    goalAmount: String(formData.get("goalAmount") ?? ""),
    deadline: String(formData.get("deadline") ?? ""),
    coverImageUrl: String(formData.get("coverImageUrl") ?? ""),
    coverPos: String(formData.get("coverPos") ?? ""),
  };
  const c = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { ownerId: true, slug: true } });
  if (!c || c.ownerId !== user.id) return { error: "Campaign not found.", values };

  const parsed = editCampaignSchema.safeParse({
    title: formData.get("title"),
    summary: formData.get("summary"),
    story: formData.get("story"),
    category: formData.get("category"),
    goalAmount: formData.get("goalAmount") || "",
    deadline: formData.get("deadline") || "",
    coverImageUrl: formData.get("coverImageUrl") || "",
    coverPos: formData.get("coverPos") || "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Please check the form.", values };
  const d = parsed.data;

  await prisma.campaign.update({
    where: { id: campaignId },
    data: {
      title: d.title,
      summary: d.summary,
      story: d.story,
      category: d.category,
      goalAmount: d.goalAmount && d.goalAmount !== "" ? toMoneyString(money(d.goalAmount)) : null,
      deadline: d.deadline && d.deadline !== "" ? new Date(`${d.deadline}T23:59:59.000Z`) : null,
      coverImageUrl: d.coverImageUrl || null,
      coverPos: normalizeCoverPos(d.coverImageUrl || null, d.coverPos),
    },
  });
  await audit({ actorType: "USER", actorId: user.id, action: "campaign.edited", targetType: "campaign", targetId: campaignId });
  revalidatePath(`/c/${c.slug}`);
  revalidatePath("/dashboard");
  return { ok: true, message: "Campaign updated." };
}

/** Pause / resume / close a campaign (owner only). */
export async function campaignStatusAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const campaignId = String(formData.get("campaignId") ?? "");
  const action = String(formData.get("action") ?? "");
  const c = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { ownerId: true, slug: true, status: true } });
  if (!c || c.ownerId !== user.id) return;
  // Don't let creators override admin moderation or approval gating.
  if (c.status === "SUSPENDED" || c.status === "PENDING_REVIEW") return;

  const target = action === "PAUSE" ? "PAUSED" : action === "RESUME" ? "ACTIVE" : action === "CLOSE" ? "CLOSED" : null;
  if (!target) return;

  await prisma.campaign.update({ where: { id: campaignId }, data: { status: target } });
  await audit({ actorType: "USER", actorId: user.id, action: `campaign.${action.toLowerCase()}`, targetType: "campaign", targetId: campaignId });
  revalidatePath(`/c/${c.slug}`);
  revalidatePath("/dashboard");
}

/** Post a progress update to a campaign (owner only). */
export async function postUpdateAction(_prev: CampaignFormState, formData: FormData): Promise<CampaignFormState> {
  const user = await requireUser();
  const campaignId = String(formData.get("campaignId") ?? "");
  const c = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { ownerId: true, slug: true } });
  if (!c || c.ownerId !== user.id) return { error: "Campaign not found." };

  const parsed = campaignUpdateSchema.safeParse({
    title: formData.get("title") || undefined,
    body: formData.get("body"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Write an update." };

  await prisma.campaignUpdate.create({
    data: { campaignId, authorId: user.id, title: parsed.data.title?.trim() || null, body: parsed.data.body },
  });
  await audit({ actorType: "USER", actorId: user.id, action: "campaign.update_posted", targetType: "campaign", targetId: campaignId });
  revalidatePath(`/c/${c.slug}`);
  return { ok: true, message: "Update posted." };
}

/** Withdraw a campaign's escrow to its payout destination (owner only). */
export async function payoutAction(_prev: CampaignFormState, formData: FormData): Promise<CampaignFormState> {
  const user = await requireUser();
  if (!rateLimit(`payout:${user.id}`, 10, 60_000).ok) {
    return { error: "Too many requests. Please wait a moment." };
  }
  const campaignId = String(formData.get("campaignId") ?? "");
  const parsed = payoutSchema.safeParse({ amount: formData.get("amount") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid amount." };

  try {
    const res = await requestCampaignPayout(campaignId, user.id, parsed.data.amount);
    revalidatePath("/dashboard");
    const human =
      res.status === "SENT"
        ? `Sent ${res.amount} to the campaign's Minecraft account.`
        : res.status === "FAILED"
          ? `Payout failed${res.error ? `: ${res.error}` : ""}. The funds were returned to the campaign.`
          : `Payout of ${res.amount} is processing.`;
    return { ok: res.status !== "FAILED", message: human };
  } catch (e) {
    if (e instanceof InsufficientFundsError) return { error: "That's more than the campaign's available balance." };
    if (e instanceof PayoutError) return { error: e.message };
    if (e instanceof PaymentsPausedError) return { error: e.message };
    throw e;
  }
}

/** Add a reward tier to a campaign (owner only). */
export async function addRewardTierAction(_prev: CampaignFormState, formData: FormData): Promise<CampaignFormState> {
  const user = await requireUser();
  const campaignId = String(formData.get("campaignId") ?? "");
  const c = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { ownerId: true, slug: true } });
  if (!c || c.ownerId !== user.id) return { error: "Campaign not found." };

  const parsed = rewardTierSchema.safeParse({
    title: formData.get("title"),
    description: formData.get("description"),
    minAmount: formData.get("minAmount"),
    limit: formData.get("limit") || "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the reward fields." };
  const d = parsed.data;

  const count = await prisma.rewardTier.count({ where: { campaignId } });
  if (count >= 20) return { error: "You've reached the maximum number of reward tiers." };

  await prisma.rewardTier.create({
    data: {
      campaignId,
      title: d.title,
      description: d.description,
      minAmount: toMoneyString(money(d.minAmount)),
      limit: d.limit && d.limit !== "" ? Number(d.limit) : null,
      sortOrder: count,
    },
  });
  await audit({ actorType: "USER", actorId: user.id, action: "campaign.reward_added", targetType: "campaign", targetId: campaignId });
  revalidatePath(`/c/${c.slug}`);
  revalidatePath("/dashboard");
  return { ok: true, message: "Reward added." };
}

/** Mark a reward-claiming contribution as delivered / not delivered (owner only).
 *  Toggling `deliver` stamps or clears the contribution's fulfilledAt. */
export async function setRewardFulfilledAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const contributionId = String(formData.get("contributionId") ?? "");
  const deliver = String(formData.get("deliver") ?? "") === "true";
  const ct = await prisma.contribution.findUnique({
    where: { id: contributionId },
    select: { rewardTierId: true, campaign: { select: { ownerId: true, slug: true } } },
  });
  // Only the owner can toggle, and only contributions that actually claimed a reward.
  if (!ct || ct.campaign.ownerId !== user.id || !ct.rewardTierId) return;

  await prisma.contribution.update({
    where: { id: contributionId },
    data: { fulfilledAt: deliver ? new Date() : null },
  });
  await audit({
    actorType: "USER",
    actorId: user.id,
    action: deliver ? "campaign.reward_delivered" : "campaign.reward_undelivered",
    targetType: "contribution",
    targetId: contributionId,
  });
  revalidatePath(`/dashboard/c/${ct.campaign.slug}`);
}

/** Delete a reward tier (owner only). */
export async function deleteRewardTierAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const tierId = String(formData.get("tierId") ?? "");
  const tier = await prisma.rewardTier.findUnique({
    where: { id: tierId },
    select: { campaign: { select: { ownerId: true, slug: true } } },
  });
  if (!tier || tier.campaign.ownerId !== user.id) return;
  await prisma.rewardTier.delete({ where: { id: tierId } });
  revalidatePath(`/c/${tier.campaign.slug}`);
  revalidatePath("/dashboard");
}
