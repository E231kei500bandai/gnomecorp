"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { requireWrite } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { getAccountFunding } from "@/lib/ads/accounts";
import { checkContent } from "@/lib/ads/content-policy";
import { dayKeyInTz } from "@/lib/ads/daykey";
import { env } from "@/lib/env";
import type { AdminActionState } from "@/components/admin/forms";

/**
 * Admin campaign review + live-campaign controls + advertiser account freeze.
 * Every action is requireWrite-gated, audited, and returns AdminActionState so the
 * admin sees the outcome inline (a held approve is an ERROR to the reviewer, not a
 * silent note). Campaign.holdReason carries the ADVERTISER-voiced explanation;
 * Campaign.reviewNote stays the admin-voiced trail.
 */

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

/** The final status writes are guarded updateMany (the pre-checks are only advisory):
 *  a campaign the owner closed between check and write must never be resurrected. */
const CHANGED = "This campaign just changed. Reload and check its status.";

class CampaignRaceError extends Error {}

function revalidateCampaignSurfaces(): void {
  revalidatePath("/admin/ads");
  revalidatePath("/admin/ads/campaigns");
  revalidatePath("/ads");
}

function revalidateAccountSurfaces(accountId: string): void {
  revalidatePath("/admin/ads/accounts");
  revalidatePath(`/admin/ads/accounts/${accountId}`);
  revalidatePath("/admin/ads/campaigns");
  revalidatePath("/ads");
}

export async function approveCampaignAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const admin = await requireWrite("ads");
  const id = str(formData, "id");
  const campaign = await prisma.campaign.findUnique({ where: { id } });
  if (!campaign || campaign.status !== "PENDING_REVIEW") {
    return { error: "This campaign is no longer awaiting review." };
  }

  // A no-go outcome keeps the campaign in review: the admin-voiced note is returned
  // to the reviewer AND kept on reviewNote; the advertiser sees holdReason.
  const hold = async (adminNote: string, advertiserNote: string): Promise<AdminActionState> => {
    await prisma.campaign.update({ where: { id }, data: { reviewNote: adminNote, holdReason: advertiserNote } });
    await audit(admin.id, "campaign.approve", { campaignId: id, name: campaign.name, outcome: "held", reviewNote: adminNote });
    revalidateCampaignSurfaces();
    return { error: adminNote };
  };

  // A hidden publisher takes no new campaigns, so don't let a queued one go live on it.
  // The admin can list it again in Ad publishers to approve.
  const pub = await prisma.publisher.findUnique({
    where: { id: campaign.publisherId },
    select: { status: true, listedForCampaigns: true },
  });
  if (!pub || pub.status !== "ACTIVE" || !pub.listedForCampaigns) {
    return hold(
      "On hold: this site is hidden from new campaigns. List it in Ad publishers to approve.",
      "Waiting on the site: it is not taking new campaigns right now.",
    );
  }
  // Guard against activating an under-funded campaign: the account must still cover
  // every budget it has committed (this one is already counted in `locked`).
  const funding = await getAccountFunding(campaign.accountId);
  if (funding.available.lt(0)) {
    return hold(
      `On hold: the advertiser's balance no longer covers this budget (short $${funding.available.abs().toFixed(2)}).`,
      "Waiting on funds: your balance no longer covers this budget. Top up to finish review.",
    );
  }
  // Content policy is the single invariant on the PENDING_REVIEW -> ACTIVE edge: block
  // here regardless of how the campaign reached review (incl. a recheck-bounced landing
  // or a host that slipped past submit).
  const policy = checkContent({ name: campaign.name, landingUrl: campaign.landingUrl });
  if (!policy.ok) {
    return hold(`On hold: ${policy.reason}`, policy.reason!);
  }

  // Guarded campaign write FIRST: if it no longer sits in review (owner closed it in
  // the race window) the whole transaction aborts and no creative is approved.
  // adminHold is cleared explicitly: approval is an admin decision, so a hold must
  // not survive it and wedge the now-active campaign's next pause.
  try {
    await prisma.$transaction(async (tx) => {
      const updated = await tx.campaign.updateMany({
        where: { id, status: "PENDING_REVIEW" },
        data: { status: "ACTIVE", adminHold: false, reviewNote: null, holdReason: null, heldFromStatus: null, dayKey: dayKeyInTz(env.adsDayTz(), new Date()) },
      });
      if (updated.count === 0) throw new CampaignRaceError();
      await tx.creative.updateMany({ where: { campaignId: id }, data: { status: "APPROVED" } });
    });
  } catch (e) {
    if (e instanceof CampaignRaceError) return { error: CHANGED };
    throw e;
  }
  await audit(admin.id, "campaign.approve", { campaignId: id, name: campaign.name, outcome: "approved" });
  revalidateCampaignSurfaces();
  return { message: "Approved. The campaign is live." };
}

export async function rejectCampaignAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const admin = await requireWrite("ads");
  const id = str(formData, "id");
  const note = str(formData, "note") || "Rejected in review";
  const campaign = await prisma.campaign.findUnique({ where: { id } });
  if (!campaign || campaign.status !== "PENDING_REVIEW") {
    return { error: "This campaign is no longer awaiting review." };
  }
  // The typed reason is what the advertiser reads, so it lands on holdReason too.
  try {
    await prisma.$transaction(async (tx) => {
      const updated = await tx.campaign.updateMany({
        where: { id, status: "PENDING_REVIEW" },
        data: { status: "REJECTED", reviewNote: note, holdReason: note },
      });
      if (updated.count === 0) throw new CampaignRaceError();
      await tx.creative.updateMany({ where: { campaignId: id }, data: { status: "REJECTED" } });
    });
  } catch (e) {
    if (e instanceof CampaignRaceError) return { error: CHANGED };
    throw e;
  }
  await audit(admin.id, "campaign.reject", { campaignId: id, name: campaign.name, note });
  revalidateCampaignSurfaces();
  return { message: "Rejected." };
}

/**
 * Admin hold: pause a live campaign so the owner CANNOT resume it (adminHold blocks
 * the owner's resume; release lifts it and restores a campaign that was running).
 * The typed reason is shown to the advertiser.
 */
export async function holdCampaignAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const admin = await requireWrite("ads");
  const id = str(formData, "id");
  const reason = str(formData, "reason");
  if (!reason) return { error: "Enter a reason. The advertiser sees it." };
  const campaign = await prisma.campaign.findUnique({ where: { id }, select: { status: true, name: true } });
  if (!campaign) return { error: "Campaign not found." };
  if (campaign.status !== "ACTIVE" && campaign.status !== "PAUSED") {
    return { error: "Only active or paused campaigns can be held." };
  }
  // heldFromStatus records what the hold interrupted so release can restore it;
  // the status guard pins the read so a stale value can never be recorded.
  const updated = await prisma.campaign.updateMany({
    where: { id, status: campaign.status, adminHold: false },
    data: {
      status: "PAUSED",
      adminHold: true,
      holdReason: reason,
      reviewNote: `Admin hold: ${reason}`,
      heldFromStatus: campaign.status,
    },
  });
  if (updated.count === 0) return { error: CHANGED };
  await audit(admin.id, "campaign.hold", { campaignId: id, name: campaign.name, reason });
  revalidateCampaignSurfaces();
  return { message: "Held. The owner cannot resume it until released." };
}

/**
 * Lift an admin hold, whatever status the campaign has reached since (a held
 * campaign can still hit COMPLETED via end date or budget; release lets the payout
 * sweep proceed). A campaign that was ACTIVE when held goes back to ACTIVE (a
 * wrongful hold should not need the owner to notice and resume); one the owner
 * had paused, or that ended while held, keeps its status.
 */
export async function releaseCampaignAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const admin = await requireWrite("ads");
  const id = str(formData, "id");
  const campaign = await prisma.campaign.findUnique({
    where: { id },
    select: { adminHold: true, name: true, status: true, heldFromStatus: true },
  });
  if (!campaign) return { error: "Campaign not found." };
  if (!campaign.adminHold) return { error: "This campaign is not on admin hold." };
  const resume = campaign.status === "PAUSED" && campaign.heldFromStatus === "ACTIVE";
  const updated = await prisma.campaign.updateMany({
    where: { id, adminHold: true, status: campaign.status },
    data: {
      adminHold: false,
      holdReason: null,
      reviewNote: null,
      heldFromStatus: null,
      ...(resume ? { status: "ACTIVE" as const } : {}),
    },
  });
  if (updated.count === 0) return { error: CHANGED };
  await audit(admin.id, "campaign.release", { campaignId: id, name: campaign.name, resumed: resume });
  revalidateCampaignSurfaces();
  return {
    message: resume
      ? "Released and resumed."
      : campaign.status === "PAUSED"
        ? "Released. It stays paused until the owner resumes it."
        : "Released.",
  };
}

/** Freeze an advertiser account: the auction skips FROZEN accounts, stopping all spend. */
export async function freezeAdAccountAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const admin = await requireWrite("money");
  const id = str(formData, "id");
  const reason = str(formData, "reason");
  if (!reason) return { error: "Enter a reason for the freeze." };
  const account = await prisma.adAccount.findUnique({ where: { id }, select: { status: true } });
  if (!account) return { error: "Account not found." };
  if (account.status === "FROZEN") return { error: "Already frozen." };
  await prisma.adAccount.update({ where: { id }, data: { status: "FROZEN" } });
  await audit(admin.id, "account.freeze", { accountId: id, reason });
  revalidateAccountSurfaces(id);
  return { message: "Frozen. Serving stops for this advertiser." };
}

export async function unfreezeAdAccountAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const admin = await requireWrite("money");
  const id = str(formData, "id");
  const account = await prisma.adAccount.findUnique({ where: { id }, select: { status: true } });
  if (!account) return { error: "Account not found." };
  if (account.status !== "FROZEN") return { error: "This account is not frozen." };
  await prisma.adAccount.update({ where: { id }, data: { status: "ACTIVE" } });
  await audit(admin.id, "account.unfreeze", { accountId: id });
  revalidateAccountSurfaces(id);
  return { message: "Unfrozen." };
}
