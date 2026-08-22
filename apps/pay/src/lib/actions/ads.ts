"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { campaignInputSchema, createCampaign, validateTargets } from "@/lib/ads/campaigns";
import { getOrCreateAdAccount, getAccountFunding, FUNDED_STATES } from "@/lib/ads/accounts";
import { formatMoney, money } from "@/lib/money";
import { fromDb } from "@/lib/ads/money";
import { isAnimatedImage, sniffImageMime, validateImageForSize } from "@/lib/ads/creative";
import { ReencodeError, reencodeAnimatedToSlot } from "@/lib/ads/reencode";
import { checkContent } from "@/lib/ads/content-policy";
import { requestAdWithdrawal } from "@/lib/ads/withdrawals";
import { notifyCampaignPending } from "@/lib/ads/discord";
import { AD_SIZES, sizeKey, type AdSize } from "@/lib/ads/placements";
import { Prisma } from "@/generated/prisma/client";

/** Resolve the current user's canonical identity (has a linked MC account). */
async function currentIdentity() {
  const user = await requireUser();
  const row = await prisma.user.findUnique({ where: { id: user.id }, select: { discordId: true } });
  if (!row?.discordId) return null;
  return prisma.identity.findUnique({ where: { discordId: row.discordId } });
}

/** Advertiser context for /ads: account + campaigns (with publisher + banners). */
export async function getAdContext() {
  const identity = await currentIdentity();
  if (!identity || !identity.mcUuid) return { linked: false as const };
  const account = await getOrCreateAdAccount(identity.id);
  const campaigns = await prisma.campaign.findMany({
    where: { accountId: account.id },
    orderBy: { createdAt: "desc" },
    include: {
      publisher: { select: { name: true, slug: true } },
      creatives: { select: { id: true, status: true, width: true, height: true } },
    },
  });
  const funding = await getAccountFunding(account.id);

  // Impressions + clicks per campaign from the PERMANENT billed rollups. Never count
  // AdDecision rows here: they include unbilled serves and are pruned after 30 days,
  // so decision counts disagree with the detail page and shrink over time.
  const ids = campaigns.map((c) => c.id);
  const statRows = ids.length
    ? await prisma.adStatDay.groupBy({
        by: ["campaignId"],
        where: { campaignId: { in: ids } },
        _sum: { impressions: true, clicks: true },
      })
    : [];
  const statsByCampaign: Record<string, { impressions: number; clicks: number }> = {};
  for (const r of statRows) {
    statsByCampaign[r.campaignId] = { impressions: r._sum.impressions ?? 0, clicks: r._sum.clicks ?? 0 };
  }

  // Deposits we received from this person but could not credit (e.g. paid before
  // linking) so we can tell them instead of the money silently vanishing.
  const unmatchedAgg = identity.mcUuid
    ? await prisma.adUnmatchedDeposit.aggregate({
        where: { initiatorUuid: identity.mcUuid, status: "OPEN" },
        _sum: { amount: true },
        _count: true,
      })
    : { _count: 0, _sum: { amount: null } };

  return {
    linked: true as const,
    mcName: identity.mcName,
    account,
    campaigns,
    statsByCampaign,
    unmatched: { count: unmatchedAgg._count, amount: unmatchedAgg._sum.amount ? unmatchedAgg._sum.amount.toFixed(2) : "0.00" },
    funding: {
      balance: funding.balance.toFixed(2),
      locked: funding.locked.toFixed(2),
      available: funding.available.toFixed(2),
    },
    fundedStates: FUNDED_STATES as readonly string[],
  };
}

export interface AdFundingSnapshot {
  balance: string;
  available: string;
  unmatchedCount: number;
}

/** Poll target for the /ads deposit card: has a deposit landed since the page loaded? */
export async function pollAdFunding(): Promise<AdFundingSnapshot | null> {
  const identity = await currentIdentity();
  if (!identity || !identity.mcUuid) return null;
  const account = await getOrCreateAdAccount(identity.id);
  const funding = await getAccountFunding(account.id);
  const unmatchedCount = await prisma.adUnmatchedDeposit.count({
    where: { initiatorUuid: identity.mcUuid, status: "OPEN" },
  });
  return { balance: funding.balance.toFixed(2), available: funding.available.toFixed(2), unmatchedCount };
}

export interface CampaignFormState {
  error?: string;
  fieldErrors?: Record<string, string>;
}

const str = (formData: FormData, k: string) => {
  const v = (formData.get(k) as string | null)?.trim();
  return v && v.length > 0 ? v : undefined;
};
const list = (formData: FormData, k: string) =>
  ((formData.get(k) as string | null) ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const num = (formData: FormData, k: string) => {
  const v = str(formData, k);
  return v === undefined ? undefined : Number(v);
};

/** Which banner sizes a set of targeted units needs (empty targets = all the publisher's sizes). */
async function neededSizes(publisherId: string, zones: string[]): Promise<AdSize[]> {
  const units = await prisma.zone.findMany({
    where: { publisherId, status: "ACTIVE", ...(zones.length ? { id: { in: zones } } : {}) },
    select: { width: true, height: true },
  });
  const keys = new Set(units.map((u) => sizeKey(u.width, u.height)));
  return AD_SIZES.filter((s) => keys.has(s.key));
}

/** Read + validate a banner upload for a size slot. null when not provided. */
async function readBanner(
  formData: FormData,
  size: AdSize,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; mime: string } | { error: string } | null> {
  const file = formData.get(`image_${size.key}`);
  if (!(file instanceof File) || file.size === 0) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());

  // The client asks us to scale an off-size animated upload to the slot (keeping the
  // animation). The flag alone is NOT trusted: we only re-encode a genuinely animated
  // file, and we re-run the authoritative gate on the RESIZED output before storing.
  if (formData.get(`reencode_${size.key}`) === "1" && isAnimatedImage(bytes)) {
    const mime = sniffImageMime(bytes);
    if (!mime) return { error: `${size.label} (${size.key}): Image must be a PNG, JPEG, GIF, or WEBP.` };
    try {
      const position = (formData.get(`crop_${size.key}`) as string | null) ?? "centre";
      const resized = await reencodeAnimatedToSlot(bytes, mime, size.width, size.height, position);
      const out = validateImageForSize(resized.bytes, size.width, size.height);
      if ("error" in out) return { error: `${size.label} (${size.key}): ${out.error}` };
      return out;
    } catch (e) {
      const msg = e instanceof ReencodeError ? e.message : "We could not resize this animation.";
      return { error: `${size.label} (${size.key}): ${msg}` };
    }
  }

  const checked = validateImageForSize(bytes, size.width, size.height);
  if ("error" in checked) return { error: `${size.label} (${size.key}): ${checked.error}` };
  return checked;
}

function issueErrors(issues: readonly { path: PropertyKey[]; message: string }[]): CampaignFormState {
  const fieldErrors: Record<string, string> = {};
  for (const iss of issues) {
    const key = String(iss.path[0] ?? "");
    if (key && !fieldErrors[key]) fieldErrors[key] = iss.message;
  }
  return { error: issues[0]?.message ?? "Please fix the highlighted fields.", fieldErrors };
}

export async function createCampaignAction(
  _prev: CampaignFormState,
  formData: FormData,
): Promise<CampaignFormState> {
  const identity = await currentIdentity();
  if (!identity || !identity.mcUuid) return { error: "Link a Minecraft account before advertising." };
  const account = await getOrCreateAdAccount(identity.id);

  const publisher = await prisma.publisher.findUnique({ where: { slug: str(formData, "publisher") ?? "" } });
  if (!publisher || publisher.status !== "ACTIVE" || !publisher.listedForCampaigns) {
    return { error: "This site is not available for new campaigns right now." };
  }

  const parsed = campaignInputSchema.safeParse({
    name: str(formData, "name"),
    maxBid: str(formData, "maxBid"),
    totalBudget: str(formData, "totalBudget"),
    dailyBudget: str(formData, "dailyBudget") ?? null,
    zones: list(formData, "zones"),
    countries: list(formData, "countries").map((c) => c.toUpperCase()),
    daypartStart: num(formData, "daypartStart") ?? null,
    daypartEnd: num(formData, "daypartEnd") ?? null,
    freqCapDaily: num(formData, "freqCapDaily") ?? 3,
    startAt: str(formData, "startAt") ?? null,
    endAt: str(formData, "endAt") ?? null,
  });
  if (!parsed.success) return issueErrors(parsed.error.issues);
  if (parsed.data.startAt && parsed.data.endAt && new Date(parsed.data.endAt) < new Date(parsed.data.startAt)) {
    return { error: "The last day is before the first day.", fieldErrors: { endAt: "Ends before it starts" } };
  }

  if (parsed.data.zones.length === 0) return { error: "Pick at least one ad placement.", fieldErrors: { zones: "Choose where your ad runs." } };
  const targetErr = await validateTargets(publisher.id, parsed.data.zones);
  if (targetErr) return { error: targetErr, fieldErrors: { zones: targetErr } };

  const landingUrl = str(formData, "landingUrl");
  if (!landingUrl || !/^https?:\/\//i.test(landingUrl)) {
    return { error: "The landing URL must start with http:// or https://", fieldErrors: { landingUrl: "Enter a full URL" } };
  }

  // Submitting for review locks the full budget out of the balance, so it must be
  // funded up front. Saving as a draft does not (nothing is committed yet).
  const intent = str(formData, "intent");

  // Bound review-queue flooding + campaign squatting from a single account.
  const [pendingCount, totalCount] = await Promise.all([
    prisma.campaign.count({ where: { accountId: account.id, status: "PENDING_REVIEW" } }),
    prisma.campaign.count({ where: { accountId: account.id } }),
  ]);
  if (totalCount >= 100) return { error: "You've reached the 100-campaign limit for one account. Delete old drafts first." };
  if (intent === "review" && pendingCount >= 5) {
    return { error: "You already have 5 campaigns awaiting review. We'll clear those before you can submit more." };
  }

  if (intent === "review") {
    if (account.status === "FROZEN") return { error: "Your ad account is frozen. You can save a draft but not submit." };
    const policy = checkContent({ name: parsed.data.name, landingUrl });
    if (!policy.ok) return { error: policy.reason!, fieldErrors: { [policy.field ?? "landingUrl"]: policy.reason! } };

    const funding = await getAccountFunding(account.id);
    const budget = money(parsed.data.totalBudget);
    if (funding.available.lt(budget)) {
      const short = budget.minus(funding.available);
      return {
        error: `Not enough available credit. You have $${formatMoney(funding.available)} free and this campaign needs $${formatMoney(budget)} (short $${formatMoney(short)}). Add credit, lower the budget, or save it as a draft.`,
        fieldErrors: { totalBudget: `Over your $${formatMoney(funding.available)} available` },
      };
    }
  }

  const sizes = await neededSizes(publisher.id, parsed.data.zones);
  const banners: { size: AdSize; bytes: Uint8Array<ArrayBuffer>; mime: string }[] = [];
  for (const size of sizes) {
    const b = await readBanner(formData, size);
    if (b === null) return { error: `Upload a ${size.width}x${size.height} banner.`, fieldErrors: { [`image_${size.key}`]: "Banner required" } };
    if ("error" in b) return { error: b.error, fieldErrors: { [`image_${size.key}`]: b.error } };
    banners.push({ size, bytes: b.bytes, mime: b.mime });
  }

  const campaign = await createCampaign(account.id, publisher.id, landingUrl, parsed.data);
  await prisma.creative.createMany({
    data: banners.map((b) => ({
      campaignId: campaign.id,
      width: b.size.width,
      height: b.size.height,
      asset: b.bytes,
      assetMime: b.mime,
    })),
  });
  if (intent === "review") {
    await prisma.campaign.update({ where: { id: campaign.id }, data: { status: "PENDING_REVIEW" } });
    await notifyCampaignPending(parsed.data.name, publisher.slug);
  }
  revalidatePath("/ads");
  redirect("/ads");
}

/**
 * Edit a campaign. Settings (name, placements, budget, bid, targeting, schedule)
 * apply immediately. New/removed banners re-enter review (creative PENDING + the
 * campaign back to PENDING_REVIEW unless it's still a draft). COMPLETED campaigns
 * are terminal: editable would mean resurrectable (a creative change re-enters
 * review and approval re-locks the budget), so they are refused outright.
 */
export async function updateCampaignAction(
  _prev: CampaignFormState,
  formData: FormData,
): Promise<CampaignFormState> {
  const identity = await currentIdentity();
  if (!identity) return { error: "Sign in to edit campaigns." };
  const campaign = await prisma.campaign.findUnique({
    where: { id: str(formData, "id") ?? "" },
    include: { account: true, creatives: true, publisher: true },
  });
  if (!campaign || campaign.account.identityId !== identity.id) return { error: "Campaign not found." };
  if (campaign.status === "COMPLETED") return { error: "This campaign has finished and can no longer be edited." };
  // An edit can trigger re-review, whose approval would silently void an admin hold
  // (approve activates the campaign). Held campaigns are locked until released.
  if (campaign.adminHold) return { error: "This campaign is on hold and cannot be edited." };

  const parsed = campaignInputSchema.safeParse({
    name: str(formData, "name"),
    maxBid: str(formData, "maxBid"),
    totalBudget: str(formData, "totalBudget"),
    dailyBudget: str(formData, "dailyBudget") ?? null,
    zones: list(formData, "zones"),
    countries: list(formData, "countries").map((c) => c.toUpperCase()),
    daypartStart: num(formData, "daypartStart") ?? null,
    daypartEnd: num(formData, "daypartEnd") ?? null,
    freqCapDaily: num(formData, "freqCapDaily") ?? 3,
    startAt: str(formData, "startAt") ?? null,
    endAt: str(formData, "endAt") ?? null,
  });
  if (!parsed.success) return issueErrors(parsed.error.issues);
  if (parsed.data.startAt && parsed.data.endAt && new Date(parsed.data.endAt) < new Date(parsed.data.startAt)) {
    return { error: "The last day is before the first day.", fieldErrors: { endAt: "Ends before it starts" } };
  }
  if (parsed.data.zones.length === 0) return { error: "Pick at least one ad placement.", fieldErrors: { zones: "Choose where your ad runs." } };
  const targetErr = await validateTargets(campaign.publisherId, parsed.data.zones);
  if (targetErr) return { error: targetErr, fieldErrors: { zones: targetErr } };
  const landingUrl = str(formData, "landingUrl");
  if (!landingUrl || !/^https?:\/\//i.test(landingUrl)) {
    return { error: "The landing URL must start with http:// or https://", fieldErrors: { landingUrl: "Enter a full URL" } };
  }

  // If the campaign already holds a budget lock (it is in a funded state), a budget
  // change must still fit within what the account can cover, excluding this
  // campaign's own current lock.
  if ((FUNDED_STATES as readonly string[]).includes(campaign.status)) {
    const funding = await getAccountFunding(campaign.accountId, campaign.id);
    const newLock = money(parsed.data.totalBudget).minus(fromDb(campaign.spentTotal));
    if (newLock.gt(funding.available)) {
      return {
        error: `That budget is more than you can cover. You have $${formatMoney(funding.available)} available beyond this campaign. Lower the budget or add credit.`,
        fieldErrors: { totalBudget: `Over your $${formatMoney(funding.available)} available` },
      };
    }
  }

  const sizes = await neededSizes(campaign.publisherId, parsed.data.zones);
  const existingBySize = new Map(campaign.creatives.map((c) => [sizeKey(c.width, c.height), c]));
  const toCreate: { size: AdSize; bytes: Uint8Array<ArrayBuffer>; mime: string }[] = [];
  let creativeChanged = false;

  for (const size of sizes) {
    const uploaded = await readBanner(formData, size);
    if (uploaded && "error" in uploaded) return { error: uploaded.error, fieldErrors: { [`image_${size.key}`]: uploaded.error } };
    const existing = existingBySize.get(size.key);
    if (uploaded) {
      toCreate.push({ size, bytes: uploaded.bytes, mime: uploaded.mime });
      creativeChanged = true;
    } else if (!existing) {
      return { error: `Upload a ${size.width}x${size.height} banner.`, fieldErrors: { [`image_${size.key}`]: "Banner required" } };
    }
  }
  // A size that's no longer targeted has its banner dropped.
  const keepSizes = new Set(sizes.map((s) => s.key));
  const droppedIds = campaign.creatives.filter((c) => !keepSizes.has(sizeKey(c.width, c.height))).map((c) => c.id);
  if (droppedIds.length) creativeChanged = true;

  // A landing-URL change on a servable campaign must re-enter review too. Otherwise
  // an approved campaign could be swapped to a banned/scam destination silently.
  const landingChanged = landingUrl !== campaign.landingUrl;
  if (campaign.status !== "DRAFT") {
    const policy = checkContent({ name: parsed.data.name, landingUrl });
    if (!policy.ok) return { error: policy.reason!, fieldErrors: { [policy.field ?? "landingUrl"]: policy.reason! } };
  }
  const reReview = (creativeChanged || landingChanged) && campaign.status !== "DRAFT";
  // A re-review requeues this campaign for approval, so treat it like a new campaign:
  // block it if the publisher has been hidden from new campaigns. Settings-only edits
  // (no re-review) still go through, so an existing campaign on a hidden publisher
  // stays manageable.
  if (reReview && (campaign.publisher.status !== "ACTIVE" || !campaign.publisher.listedForCampaigns)) {
    return { error: "This site is not available for new campaigns right now." };
  }

  await prisma.$transaction(async (tx) => {
    await tx.campaign.update({
      where: { id: campaign.id },
      data: {
        name: parsed.data.name,
        landingUrl,
        zones: parsed.data.zones,
        countries: [], // country targeting removed: no geo-IP backend, so it excluded campaigns from every auction
        daypartStart: parsed.data.daypartStart ?? null,
        daypartEnd: parsed.data.daypartEnd ?? null,
        freqCapDaily: parsed.data.freqCapDaily,
        maxBid: parsed.data.maxBid,
        totalBudget: parsed.data.totalBudget,
        dailyBudget: parsed.data.dailyBudget ?? null,
        startAt: parsed.data.startAt ? new Date(parsed.data.startAt) : null,
        endAt: parsed.data.endAt ? new Date(parsed.data.endAt) : null,
        ...(reReview ? { status: "PENDING_REVIEW", reviewNote: null, holdReason: null } : {}),
      },
    });
    if (droppedIds.length) await tx.creative.deleteMany({ where: { id: { in: droppedIds } } });
    for (const b of toCreate) {
      // Replace the creative for this size.
      await tx.creative.deleteMany({ where: { campaignId: campaign.id, width: b.size.width, height: b.size.height } });
      await tx.creative.create({
        data: { campaignId: campaign.id, width: b.size.width, height: b.size.height, asset: b.bytes, assetMime: b.mime, status: "PENDING" },
      });
    }
  });

  if (reReview) await notifyCampaignPending(parsed.data.name, campaign.publisher.slug);
  revalidatePath("/ads");
  redirect("/ads");
}

/** Inline-feedback state for the small campaign actions (submit/pause/close/delete). */
export interface CampaignActionState {
  message?: string;
  error?: string;
}

async function ownedCampaign(campaignId: string) {
  const identity = await currentIdentity();
  if (!identity) return null;
  const campaign = await prisma.campaign.findUnique({ where: { id: campaignId }, include: { account: true } });
  if (!campaign || campaign.account.identityId !== identity.id) return null;
  return campaign;
}

export async function submitCampaignAction(
  _prev: CampaignActionState,
  formData: FormData,
): Promise<CampaignActionState> {
  const campaign = await ownedCampaign(String(formData.get("id") ?? ""));
  if (!campaign) return { error: "Campaign not found." };
  if (campaign.status !== "DRAFT" && campaign.status !== "REJECTED") {
    return { error: "Only a draft or rejected campaign can be submitted." };
  }
  if (campaign.account.status === "FROZEN") return { error: "Your ad account is frozen." };
  const creatives = await prisma.creative.count({ where: { campaignId: campaign.id } });
  if (creatives === 0) return { error: "Upload a banner before submitting." };
  // The publisher may have been hidden from new campaigns after this draft was made.
  const pub = await prisma.publisher.findUnique({
    where: { id: campaign.publisherId },
    select: { status: true, listedForCampaigns: true },
  });
  if (!pub || pub.status !== "ACTIVE" || !pub.listedForCampaigns) {
    return { error: "This site is not taking new campaigns right now." };
  }
  // Cap concurrent submissions per account (mirror the create-review cap) so a user
  // can't create many drafts then submit them all at once to flood review.
  const pending = await prisma.campaign.count({
    where: { accountId: campaign.accountId, status: "PENDING_REVIEW" },
  });
  if (pending >= 5) return { error: "You already have 5 campaigns awaiting review. Wait for those first." };
  // Content policy gate (gambling/adult/scam + allow/blocklist) before it can serve.
  const policy = checkContent({ name: campaign.name, landingUrl: campaign.landingUrl });
  if (!policy.ok) return { error: policy.reason! };
  // Submitting locks the budget, so the account must have it free right now.
  const funding = await getAccountFunding(campaign.accountId);
  const budget = fromDb(campaign.totalBudget);
  if (funding.available.lt(budget)) {
    const short = budget.minus(funding.available);
    return { error: `Not enough available credit: add $${formatMoney(short)} more to cover this $${formatMoney(budget)} budget.` };
  }
  await prisma.campaign.updateMany({
    where: { id: campaign.id, status: { in: ["DRAFT", "REJECTED"] } },
    data: { status: "PENDING_REVIEW", holdReason: null },
  });
  await notifyCampaignPending(campaign.name);
  revalidatePath("/ads");
  revalidatePath(`/ads/${campaign.id}`);
  return { message: "Submitted for review." };
}

export async function setCampaignPausedAction(
  _prev: CampaignActionState,
  formData: FormData,
): Promise<CampaignActionState> {
  const campaign = await ownedCampaign(String(formData.get("id") ?? ""));
  if (!campaign) return { error: "Campaign not found." };
  const pause = formData.get("pause") === "1";
  if (pause) {
    if (campaign.status !== "ACTIVE") return { error: "Only a running campaign can be paused." };
    await prisma.campaign.updateMany({ where: { id: campaign.id, status: "ACTIVE" }, data: { status: "PAUSED" } });
    revalidatePath("/ads");
    revalidatePath(`/ads/${campaign.id}`);
    return { message: "Paused." };
  }
  if (campaign.status !== "PAUSED") return { error: "Only a paused campaign can be resumed." };
  if (campaign.adminHold) {
    return { error: campaign.holdReason ? `On hold: ${campaign.holdReason}` : "This campaign is on hold and cannot be resumed." };
  }
  // Clear the self-serve hold reason (e.g. the out-of-funds pause) on resume; admin
  // holds never reach this write (the branch requires adminHold false).
  await prisma.campaign.updateMany({
    where: { id: campaign.id, status: "PAUSED", adminHold: false },
    data: { status: "ACTIVE", holdReason: null },
  });
  revalidatePath("/ads");
  revalidatePath(`/ads/${campaign.id}`);
  return { message: "Resumed." };
}

/**
 * Close a campaign the advertiser is done with. Ends it (COMPLETED) and releases
 * its remaining budget lock back to the available balance. Whatever it already
 * spent stays spent (the publisher's accrued share is paid out as usual). Drafts
 * hold no lock and never ran, so they are deleted, not closed.
 */
export async function closeCampaignAction(
  _prev: CampaignActionState,
  formData: FormData,
): Promise<CampaignActionState> {
  const campaign = await ownedCampaign(String(formData.get("id") ?? ""));
  if (!campaign) return { error: "Campaign not found." };
  if (campaign.status === "DRAFT") return { error: "A draft has nothing to close. Delete it instead." };
  if (campaign.status === "COMPLETED") return { error: "This campaign is already closed." };
  // Closing flips the campaign COMPLETED, and the completed-campaign sweep pays the
  // publisher immediately. A held campaign is under fraud review; letting its owner
  // close it would cash out the flagged accruals before an admin looks.
  if (campaign.adminHold) return { error: "This campaign is under review and cannot be closed." };
  await prisma.campaign.updateMany({
    where: { id: campaign.id, status: { in: ["PENDING_REVIEW", "ACTIVE", "PAUSED", "REJECTED"] }, adminHold: false },
    data: { status: "COMPLETED" },
  });
  revalidatePath("/ads");
  revalidatePath(`/ads/${campaign.id}`);
  return { message: "Closed. Unspent budget is back in your balance." };
}

/** Hard-delete a DRAFT that never ran (no spend, no serves). Anything else is refused. */
export async function deleteCampaignAction(
  _prev: CampaignActionState,
  formData: FormData,
): Promise<CampaignActionState> {
  const campaign = await ownedCampaign(String(formData.get("id") ?? ""));
  if (!campaign) return { error: "Campaign not found." };
  if (campaign.status !== "DRAFT") return { error: "Only drafts can be deleted." };
  if (!fromDb(campaign.spentTotal).isZero()) return { error: "This draft has recorded spend and cannot be deleted." };
  const decisions = await prisma.adDecision.count({ where: { campaignId: campaign.id } });
  if (decisions > 0) return { error: "This campaign has served ads and cannot be deleted." };
  // Guarded delete: only a still-DRAFT row goes; a concurrent submit wins the race.
  let deleted;
  try {
    deleted = await prisma.campaign.deleteMany({ where: { id: campaign.id, status: "DRAFT" } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003") {
      return { error: "This campaign has linked records and cannot be deleted." };
    }
    throw e;
  }
  if (deleted.count === 0) return { error: "This campaign just changed. Reload and check its status." };
  revalidatePath("/ads");
  redirect("/ads");
}

export interface WithdrawFormState {
  error?: string;
  done?: string;
}

/**
 * Withdraw uncommitted ad credit back to the advertiser's linked in-game account.
 * The reserve happens here (web); the worker sends it from GnomeBeacon shortly after.
 */
export async function withdrawAdCreditAction(
  _prev: WithdrawFormState,
  formData: FormData,
): Promise<WithdrawFormState> {
  const identity = await currentIdentity();
  if (!identity || !identity.mcUuid) return { error: "Link a Minecraft account first." };
  const res = await requestAdWithdrawal(identity.id, str(formData, "amount") ?? "");
  if (!res.ok) return { error: res.error };
  revalidatePath("/wallet");
  revalidatePath("/ads");
  return { done: `Withdrawing $${formatMoney(res.amount)} to your account. It usually lands within a minute or two.` };
}
