"use server";

import { revalidatePath } from "next/cache";
import { requireWrite } from "@/lib/auth";
import { seedGovReliefCampaigns } from "@/lib/gov-relief";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { LedgerTxnType, WithdrawalStatus } from "@/generated/prisma/enums";
import { Decimal, money, toMoneyString, parsePositiveAmount, MoneyError } from "@/lib/money";
import {
  SINGLETON,
  getSingletonId,
  getUserAccountId,
  postTransaction,
  InsufficientFundsError,
} from "@/lib/ledger";
import { retryStuckWithdrawals, adminReturnWalletBalance, WithdrawalError } from "@/lib/withdrawals";
import { resolveUserId } from "@/lib/user-search";
import { retryStuckPayouts, adminPayoutEscrowToOwner, PayoutError } from "@/lib/campaign-payouts";
import { escheatCampaignEscrow, escheatUserWallet, EscheatError } from "@/lib/escheat";
import { refundContributionInTx, refundCampaignContributions, RefundError } from "@/lib/refunds";
import {
  retryStuckFirmWithdrawals,
  getFirmWithdrawable,
  resolveRecipient,
  withdrawFirm,
  FirmWithdrawalError,
  type FirmWithdrawalResult,
} from "@/lib/firm-withdrawals";
import { rateLimit } from "@/lib/ratelimit";
import { audit } from "@/lib/audit";
import { normalizeBgColor } from "@/lib/site-status";
import { isPaymentsPaused, PaymentsPausedError } from "@/lib/site-settings";
import { finalizeLink } from "@/lib/verification";

export interface AdminActionState {
  error?: string;
  message?: string;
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

  await prisma.siteSettings.upsert({
    where: { id: 1 },
    create: { id: 1, shutdown, headline: headline || null, message: message || null, bgColor, updatedById: admin.id },
    update: { shutdown, headline: headline || null, message: message || null, bgColor, updatedById: admin.id },
  });

  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.set_site_status", data: { shutdown, bgColor } });
  revalidatePath("/", "layout");
  return { message: shutdown ? "Site is now shut down for non-admins." : "Site is live for everyone." };
}

/**
 * Toggle "payments paused" mode: blocks Treasury cash-in/out (deposits +
 * withdrawals/payouts) and shows a site-wide banner. Browsing, contributing, and
 * posting campaign updates keep working. Independent of the full shutdown switch.
 */
export async function setPaymentsStatusAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("settings");

  const paymentsPaused = formData.get("paymentsPaused") === "on";
  const paymentsMessage = String(formData.get("paymentsMessage") ?? "").trim().slice(0, 2000);

  await prisma.siteSettings.upsert({
    where: { id: 1 },
    create: { id: 1, paymentsPaused, paymentsMessage: paymentsMessage || null, updatedById: admin.id },
    update: { paymentsPaused, paymentsMessage: paymentsMessage || null, updatedById: admin.id },
  });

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

  const patch = {
    topMediaEnabled: enabled,
    topMediaUrl: url,
    topMediaType: type,
    topMediaAlt: alt,
    topMediaLink: link,
    topMediaAutoplay: autoplay,
    topMediaLoop: loop,
  };
  await prisma.siteSettings.upsert({
    where: { id: 1 },
    create: { id: 1, ...patch, updatedById: admin.id },
    update: { ...patch, updatedById: admin.id },
  });

  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.set_top_media", data: { enabled, type, hasUrl: !!url } });
  revalidatePath("/", "layout");
  return { message: enabled ? "Featured media is live at the top of the site." : "Featured media saved (hidden for now)." };
}

/**
 * Reconcile a parked UNATTRIBUTED deposit by crediting it to a player. Built for
 * link-verification micro-deposits that arrived after their challenge expired
 * (e.g. during a Treasury outage): moves the funds UNATTRIBUTED -> the user's
 * wallet, and when the payer UUID is unlinked + the user is unlinked + a matching
 * lapsed challenge exists (the unique amount proves intent), also completes their
 * link. Otherwise it credits only. Pick the suggested user or paste a user id.
 */
export async function attributeUnattributedAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("deposits");
  const postingIdRaw = String(formData.get("postingId") ?? "").trim();
  const identifier = String(formData.get("userId") ?? "").trim();
  if (!postingIdRaw || !identifier) return { error: "Posting and user are both required." };

  let pid: bigint;
  try {
    pid = BigInt(postingIdRaw);
  } catch {
    return { error: "Invalid posting id." };
  }

  const posting = await prisma.processedPosting.findUnique({ where: { postingId: pid } });
  if (!posting || posting.kind !== "UNATTRIBUTED") return { error: "That posting isn't a parked unattributed deposit." };
  if (posting.resolvedAt) return { error: "That deposit is already resolved. Refresh the page." };
  const amount = posting.amount ? money(posting.amount.toString()) : new Decimal(0);
  if (!amount.gt(0)) return { error: "Nothing to credit (zero amount)." };

  const userId = await resolveUserId(identifier);
  if (!userId) return { error: "No user matches that identifier (name / uuid / discord / id)." };

  const uuid = posting.initiatorUuid;

  // Decide whether we can also complete the link: only when the payer UUID is
  // unlinked, the chosen user is unlinked, AND a matching lapsed challenge exists
  // (its unique amount is the proof the user controls that MC account).
  let verificationId: string | null = null;
  let playerName = "";
  if (uuid && posting.amount) {
    const [byUuid, byUser] = await Promise.all([
      prisma.minecraftLink.findUnique({ where: { uuid }, select: { userId: true } }),
      prisma.minecraftLink.findUnique({ where: { userId }, select: { uuid: true } }),
    ]);
    if (!byUuid && !byUser) {
      const v = await prisma.linkVerification.findFirst({
        where: { userId, amount: posting.amount, status: { in: ["PENDING", "EXPIRED"] } },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      });
      if (v) {
        verificationId = v.id;
        try {
          playerName = (await resolveRecipient(uuid)).name?.trim() || uuid.slice(0, 8);
        } catch {
          playerName = uuid.slice(0, 8);
        }
      }
    }
  }

  try {
    await prisma.$transaction(async (tx) => {
      const fresh = await tx.processedPosting.findUnique({ where: { postingId: pid }, select: { resolvedAt: true } });
      if (!fresh || fresh.resolvedAt) throw new Error("RECONCILE_CONFLICT");

      if (verificationId && uuid) {
        await finalizeLink(tx, { verificationId, userId, uuid, playerName, postingId: pid });
      }

      const unattId = await getSingletonId(SINGLETON.UNATTRIBUTED, tx);
      const userAcct = await getUserAccountId(userId, tx);
      await postTransaction(
        {
          type: LedgerTxnType.DEPOSIT,
          memo: `Admin-attributed deposit (posting ${pid})`,
          metadata: { postingId: pid.toString(), uuid, userId, adminId: admin.id },
          postings: [
            { accountId: unattId, amount: amount.negated() },
            { accountId: userAcct, amount },
          ],
        },
        tx,
      );

      await tx.processedPosting.update({ where: { postingId: pid }, data: { resolvedAt: new Date() } });
    });
  } catch (e) {
    if (e instanceof Error && e.message === "RECONCILE_CONFLICT") return { error: "That deposit was just resolved. Refresh." };
    if (e instanceof InsufficientFundsError) {
      return {
        error:
          'The unattributed pool no longer holds these funds. They were already swept to operating capital. Use "Sweep to operating" to clear the stale rows.',
      };
    }
    if (e && typeof e === "object" && "code" in e && (e as { code?: string }).code === "P2002") {
      return { error: "That account got linked elsewhere. Refresh; you can still credit without linking." };
    }
    throw e;
  }

  await audit({
    actorType: "ADMIN",
    actorId: admin.id,
    action: "admin.attribute_unattributed",
    targetType: "posting",
    targetId: pid.toString(),
    data: { userId, uuid, amount: toMoneyString(amount), linked: !!verificationId },
  });
  revalidatePath("/admin/deposits");
  revalidatePath("/admin");
  return {
    message: verificationId
      ? `Credited $${toMoneyString(amount)} and linked ${playerName || uuid}.`
      : `Credited $${toMoneyString(amount)} to the user.`,
  };
}

/**
 * Move parked UNATTRIBUTED funds into OPERATING capital and mark every parked
 * deposit resolved. Keeps reconciliation intact (UNATTRIBUTED and OPERATING are
 * both internal-claim accounts, so the total is unchanged). Marking the postings
 * resolved is essential: otherwise they linger in the "needs resolution" list
 * after their funds are gone, and a later "Credit" attempt would underflow the
 * now-empty pool.
 */
export async function sweepUnattributedAction(_prev: AdminActionState, _formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("deposits");
  const result = await prisma.$transaction(async (tx) => {
    const unattId = await getSingletonId(SINGLETON.UNATTRIBUTED, tx);
    const operatingId = await getSingletonId(SINGLETON.OPERATING, tx);
    const unatt = await tx.ledgerAccount.findUniqueOrThrow({ where: { id: unattId }, select: { balance: true } });
    const amount = money(unatt.balance.toString());

    // Clear the parked deposits from the resolution list regardless of balance:
    // sweeping books them as firm revenue, so they're no longer actionable. This
    // also self-heals rows orphaned by an earlier sweep that didn't resolve them.
    const cleared = await tx.processedPosting.updateMany({
      where: { kind: "UNATTRIBUTED", resolvedAt: null },
      data: { resolvedAt: new Date() },
    });

    if (amount.gt(0)) {
      await postTransaction(
        {
          type: LedgerTxnType.ADJUSTMENT,
          memo: "Admin sweep UNATTRIBUTED -> OPERATING",
          postings: [
            { accountId: unattId, amount: amount.negated() },
            { accountId: operatingId, amount },
          ],
        },
        tx,
      );
    }
    return { swept: toMoneyString(amount), cleared: cleared.count };
  });
  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.sweep_unattributed", data: result });
  revalidatePath("/admin");
  revalidatePath("/admin/deposits");
  return {
    message: `Swept $${result.swept} into operating capital${result.cleared ? `, cleared ${result.cleared} parked deposit(s)` : ""}.`,
  };
}

/** Re-attempt all stuck outflows (wallet withdrawals, campaign payouts, firm withdrawals). */
export async function retryWithdrawalsAction(_prev: AdminActionState, _formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("withdrawals");
  // Each retry fans out up to ~75 Treasury sends, so cap how often it can be fired
  // to protect the shared Treasury rate limit (even from an admin).
  if (!rateLimit(`admin-retry-outflows:${admin.id}`, 3, 60_000).ok) {
    return { error: "Too many retries. Please wait a moment before retrying again." };
  }
  if (await isPaymentsPaused()) return { error: "Payments are paused. Resume payments before retrying stuck transfers." };
  const [w, p, f] = await Promise.all([retryStuckWithdrawals(), retryStuckPayouts(), retryStuckFirmWithdrawals()]);
  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.retry_outflows", data: { withdrawals: w, payouts: p, firm: f } });
  revalidatePath("/admin");
  revalidatePath("/admin/withdrawals");
  return { message: `Re-attempted ${w + p + f} stuck transfer(s).` };
}

/** Create (or refresh) the six temporary Government Relief campaigns. They come up
 *  ACTIVE but UNFEATURED; feature them from the campaigns panel to launch publicly. */
export async function seedGovReliefAction(_prev: AdminActionState, _formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("campaigns");
  if (!rateLimit(`seed-gov-relief:${admin.id}`, 3, 60_000).ok) {
    return { error: "Too many requests. Please wait a moment." };
  }
  const { created, updated } = await seedGovReliefCampaigns(admin.id);
  await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.seed_gov_relief", data: { created, updated } });
  revalidatePath("/admin/campaigns");
  revalidatePath("/");
  return { message: `Government Relief: ${created} created, ${updated} refreshed. They are unfeatured. Feature them to launch.` };
}

export interface FirmWithdrawPreview {
  ok: boolean;
  error?: string;
  recipientName?: string;
  recipientUuid?: string;
  amount?: string;
  max?: string;
}

/** Step 1 of a firm withdrawal: resolve the recipient + validate against the cap (no money moves). */
export async function previewFirmWithdrawal(recipient: string, amountInput: string): Promise<FirmWithdrawPreview> {
  await requireWrite("treasury");
  let amount: Decimal;
  try {
    amount = parsePositiveAmount(amountInput);
  } catch (e) {
    return { ok: false, error: e instanceof MoneyError ? e.message : "Invalid amount." };
  }
  try {
    const [recip, w] = await Promise.all([resolveRecipient(recipient), getFirmWithdrawable()]);
    const common = { recipientName: recip.name, recipientUuid: recip.uuid, amount: toMoneyString(amount), max: w.max };
    if (amount.gt(money(w.max))) {
      return { ok: false, error: `Only $${w.max} is withdrawable (operating capital). Wallets and campaign escrow aren't firm funds.`, ...common };
    }
    return { ok: true, ...common };
  } catch (e) {
    if (e instanceof FirmWithdrawalError) return { ok: false, error: e.message };
    throw e;
  }
}

export interface FirmWithdrawActionResult {
  ok: boolean;
  error?: string;
  message?: string;
  status?: string;
}

/** Step 2: reserve the firm funds and send the real Treasury transfer. */
export async function firmWithdrawAction(recipient: string, amountInput: string): Promise<FirmWithdrawActionResult> {
  const admin = await requireWrite("treasury");
  if (!rateLimit(`firm-withdraw:${admin.id}`, 8, 60_000).ok) {
    return { ok: false, error: "Too many withdrawals just now. Wait a moment and try again." };
  }
  try {
    const result: FirmWithdrawalResult = await withdrawFirm(admin.id, recipient, amountInput);
    revalidatePath("/admin/treasury");
    revalidatePath("/admin");
    if (result.status === "SENT") {
      return { ok: true, status: result.status, message: `Sent $${result.amount} to ${result.recipient} (Treasury txn ${result.dcapiTxnId}).` };
    }
    if (result.status === "NEEDS_RECONCILE") {
      return {
        ok: false,
        status: result.status,
        error: `Send is unconfirmed (${result.error ?? "transient error"}). Check the Treasury before re-sending. Do not just retry; the transfer may have landed.`,
      };
    }
    return { ok: false, status: result.status, error: result.error ?? "Withdrawal failed and was refunded back to the firm." };
  } catch (e) {
    if (e instanceof FirmWithdrawalError || e instanceof MoneyError || e instanceof PaymentsPausedError) return { ok: false, error: e.message };
    throw e;
  }
}

/** Moderate a campaign: feature / suspend / approve (PENDING_REVIEW). */
export async function campaignAdminAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("campaigns");
  const id = String(formData.get("campaignId") ?? "");
  const action = String(formData.get("action") ?? "");
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 500);
  const c = await prisma.campaign.findUnique({ where: { id }, select: { slug: true } });
  if (!c) return { error: "Campaign not found." };

  const data: Prisma.CampaignUpdateInput = {};
  let msg = "";
  switch (action) {
    case "FEATURE":
      data.featured = true;
      msg = "Featured.";
      break;
    case "UNFEATURE":
      data.featured = false;
      msg = "Unfeatured.";
      break;
    case "SUSPEND":
      data.status = "SUSPENDED";
      // The reason is shown to the owner on their campaign page (see CampaignDetail).
      data.suspendedReason = reason || null;
      msg = "Suspended.";
      break;
    case "UNSUSPEND":
    case "APPROVE":
      data.status = "ACTIVE";
      data.suspendedReason = null; // clear the explanation when it goes live again
      msg = action === "APPROVE" ? "Approved & live." : "Re-activated.";
      break;
    default:
      return { error: "Unknown action." };
  }
  await prisma.campaign.update({ where: { id }, data });
  await audit({
    actorType: "ADMIN",
    actorId: admin.id,
    action: `admin.campaign_${action.toLowerCase()}`,
    targetType: "campaign",
    targetId: id,
    ...(action === "SUSPEND" ? { data: { reason: reason || null } } : {}),
  });
  revalidatePath("/admin/campaigns");
  revalidatePath(`/c/${c.slug}`);
  revalidatePath("/");
  return { message: msg };
}

/**
 * Suspend or reinstate a user. Suspending locks them out of the entire site
 * (every server action + page rejects them; see requireUser), drops them from the
 * public leaderboard, and takes down all their live campaigns (ACTIVE / PAUSED /
 * PENDING_REVIEW -> SUSPENDED, flagged so a reinstatement restores exactly those).
 * Admins/owner can't be suspended here - role changes go through /admin/access.
 */
export async function suspendUserAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("players");
  const identifier = String(formData.get("userId") ?? "").trim();
  const action = String(formData.get("action") ?? "");
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 500);
  if (!identifier) return { error: "No user specified." };

  const userId = await resolveUserId(identifier);
  if (!userId) return { error: "No user matches that identifier." };

  const target = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, suspendedAt: true } });
  if (!target) return { error: "User not found." };
  if (target.role === "ADMIN" || target.role === "SUPER_ADMIN") {
    return { error: "Staff accounts can't be suspended here. Remove their role in Access first." };
  }
  if (userId === admin.id) return { error: "You can't suspend yourself." };

  if (action === "SUSPEND") {
    if (target.suspendedAt) return { error: "That user is already suspended." };
    const { count } = await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { suspendedAt: new Date(), suspendedReason: reason || null, suspendedById: admin.id },
      });
      // Take down their live campaigns, remembering which ones we touched so an
      // unsuspend can put them back (and not campaigns an admin suspended directly).
      const res = await tx.campaign.updateMany({
        where: { ownerId: userId, status: { in: ["ACTIVE", "PAUSED", "PENDING_REVIEW"] } },
        data: {
          status: "SUSPENDED",
          suspendedWithOwner: true,
          suspendedReason: reason ? `Owner account suspended: ${reason}` : "Owner account suspended.",
        },
      });
      return { count: res.count };
    });
    await audit({
      actorType: "ADMIN",
      actorId: admin.id,
      action: "admin.suspend_user",
      targetType: "user",
      targetId: userId,
      data: { reason: reason || null, campaignsSuspended: count },
    });
    revalidatePath("/admin/players");
    revalidatePath("/leaderboard");
    revalidatePath("/");
    return { message: `User suspended${count ? `, ${count} campaign(s) taken down` : ""}.` };
  }

  if (action === "UNSUSPEND") {
    if (!target.suspendedAt) return { error: "That user isn't suspended." };
    const { count } = await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { suspendedAt: null, suspendedReason: null, suspendedById: null },
      });
      // Restore only the campaigns this suspension took down.
      const res = await tx.campaign.updateMany({
        where: { ownerId: userId, suspendedWithOwner: true },
        data: { status: "ACTIVE", suspendedWithOwner: false, suspendedReason: null },
      });
      return { count: res.count };
    });
    await audit({
      actorType: "ADMIN",
      actorId: admin.id,
      action: "admin.unsuspend_user",
      targetType: "user",
      targetId: userId,
      data: { campaignsRestored: count },
    });
    revalidatePath("/admin/players");
    revalidatePath("/leaderboard");
    revalidatePath("/");
    return { message: `User reinstated${count ? `, ${count} campaign(s) restored` : ""}.` };
  }

  return { error: "Unknown action." };
}

/** Refund a contribution from campaign escrow back to the contributor's wallet (if funds remain). */
export async function refundContributionAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("players");
  const contributionId = String(formData.get("contributionId") ?? "").trim();
  if (!contributionId) return { error: "Enter a contribution id." };

  try {
    const { net, slug } = await prisma.$transaction((tx) => refundContributionInTx(tx, contributionId, admin.id));
    await audit({ actorType: "ADMIN", actorId: admin.id, action: "admin.refund_contribution", targetType: "contribution", targetId: contributionId, data: { net: toMoneyString(net) } });
    revalidatePath("/admin");
    revalidatePath(`/c/${slug}`);
    return { message: `Refunded ${toMoneyString(net)} to the contributor's wallet.` };
  } catch (e) {
    if (e instanceof InsufficientFundsError) {
      return { error: "The campaign's escrow no longer holds those funds (already paid out), so it can't be refunded." };
    }
    if (e instanceof RefundError) return { error: e.code === "NOT_FOUND" ? "Contribution not found." : "That contribution was already refunded." };
    throw e;
  }
}

/**
 * Force-return a SUSPENDED user's custodied funds back out through the Treasury,
 * reusing the normal reserve + send + reconcile machinery. Three modes:
 *  - kind=wallet         -> the user's wallet balance to their linked MC account
 *  - kind=escrow_owner   -> a campaign's full escrow to the owner's linked MC account
 *  - kind=escrow_refund  -> a campaign's escrow back to its donors' wallets
 * Restricted to suspended users (active users withdraw themselves) and audited.
 */
export async function returnFundsAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("players");
  if (!rateLimit(`return-funds:${admin.id}`, 10, 60_000).ok) {
    return { error: "Too many fund returns just now. Wait a moment and try again." };
  }
  const kind = String(formData.get("kind") ?? "");
  const userId = String(formData.get("userId") ?? "").trim();
  const campaignId = String(formData.get("campaignId") ?? "").trim();

  try {
    if (kind === "wallet") {
      if (!userId) return { error: "No user specified." };
      const u = await prisma.user.findUnique({ where: { id: userId }, select: { suspendedAt: true } });
      if (!u) return { error: "User not found." };
      if (!u.suspendedAt) return { error: "Only a suspended user's funds can be force-returned." };

      const r = await adminReturnWalletBalance(userId, admin.id);
      revalidatePath("/admin/players");
      revalidatePath("/admin");
      if (r.nothingToReturn) return { message: "No wallet balance to return." };
      if (r.status === WithdrawalStatus.SENT) return { message: `Returned $${r.amount} to their Minecraft account.` };
      if (r.status === WithdrawalStatus.NEEDS_RECONCILE) {
        return { error: `Return is unconfirmed (${r.error ?? "transient error"}). Check the Treasury before retrying; the transfer may have landed.` };
      }
      if (r.status === WithdrawalStatus.PENDING) {
        return { message: `$${r.amount} is reserved and queued; it will send to their Minecraft account when payments resume.` };
      }
      return { error: `Return failed and was put back in their wallet${r.error ? `: ${r.error}` : ""}.` };
    }

    if (kind === "escrow_owner" || kind === "escrow_refund") {
      if (!campaignId) return { error: "No campaign specified." };
      const c = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { slug: true, owner: { select: { suspendedAt: true } } } });
      if (!c) return { error: "Campaign not found." };
      if (!c.owner.suspendedAt) return { error: "Only a suspended user's funds can be force-returned." };

      if (kind === "escrow_owner") {
        const r = await adminPayoutEscrowToOwner(campaignId, admin.id);
        revalidatePath("/admin/players");
        revalidatePath("/admin");
        revalidatePath(`/c/${c.slug}`);
        if (r.nothingToReturn) return { message: "No escrow to pay out." };
        if (r.status === WithdrawalStatus.SENT) return { message: `Paid $${r.amount} of escrow to the owner's Minecraft account.` };
        if (r.status === WithdrawalStatus.NEEDS_RECONCILE) {
          return { error: `Payout is unconfirmed (${r.error ?? "transient error"}). Check the Treasury before retrying; it may have landed.` };
        }
        if (r.status === WithdrawalStatus.PENDING) {
          return { message: `$${r.amount} of escrow is reserved and queued; it will send to the owner when payments resume.` };
        }
        return { error: `Payout failed and was returned to escrow${r.error ? `: ${r.error}` : ""}.` };
      }

      const r = await refundCampaignContributions(campaignId, admin.id);
      revalidatePath("/admin/players");
      revalidatePath("/admin");
      revalidatePath(`/c/${c.slug}`);
      if (r.refunded === 0 && r.skipped === 0) return { message: "No contributions to refund." };
      return {
        message: `Refunded $${r.total} across ${r.refunded} contribution(s)${r.skipped ? `, skipped ${r.skipped} (escrow already paid out)` : ""}.`,
      };
    }

    return { error: "Unknown action." };
  } catch (e) {
    if (e instanceof PaymentsPausedError) return { error: "Payments are paused. Resume payments before returning funds." };
    if (e instanceof WithdrawalError || e instanceof PayoutError) return { error: e.message };
    if (e instanceof InsufficientFundsError) return { error: "Those funds are no longer held (already returned or paid out)." };
    throw e;
  }
}

/**
 * Escheat a permanently-deported campaign owner's stranded escrow into the owner's
 * (SUPER_ADMIN) own GnomeFundMe wallet. Internal ledger reclassification only
 * (CAMPAIGN escrow -> USER wallet, no Treasury send), reconcile-neutral, with a
 * required legal basis recorded on the ledger txn + audit log. Owner-only; the
 * operator identifies the campaign. Gated on treasury write first (fails closed for
 * non-money roles), then narrowed to the owner.
 */
export async function escheatEscrowAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("treasury");
  if (admin.role !== "SUPER_ADMIN") return { error: "Only the owner can escheat campaign escrow." };
  if (!rateLimit(`escheat:${admin.id}`, 10, 60_000).ok) {
    return { error: "Too many escheats just now. Wait a moment and try again." };
  }
  const campaignId = String(formData.get("campaignId") ?? "").trim();
  const amountInput = String(formData.get("amount") ?? "").trim();
  const legalBasis = String(formData.get("legalBasis") ?? "").trim().slice(0, 1000);
  if (!campaignId) return { error: "No campaign specified." };
  if (legalBasis.length < 3) return { error: "Enter the legal basis for the escheat." };

  try {
    const r = await escheatCampaignEscrow(campaignId, admin.id, { amountInput: amountInput || undefined, legalBasis });
    revalidatePath("/admin/campaigns");
    revalidatePath(`/admin/campaigns/${campaignId}`);
    revalidatePath("/admin");
    revalidatePath("/wallet");
    if (r.nothingToClaim) return { message: "No escrow to escheat." };
    return { message: `Escheated $${r.amount} of escrow into your wallet.` };
  } catch (e) {
    if (e instanceof EscheatError) return { error: e.message };
    if (e instanceof InsufficientFundsError) return { error: "The escrow no longer holds those funds." };
    if (e instanceof MoneyError) return { error: e.message };
    throw e;
  }
}

/**
 * Escheat a permanently-deported user's stranded wallet balance into the owner's
 * (SUPER_ADMIN) own GnomeFundMe wallet. Internal ledger reclassification only
 * (USER wallet -> USER wallet, no Treasury send), reconcile-neutral, with a
 * required legal basis recorded on the ledger txn + audit log. Owner-only; the
 * operator identifies the user.
 */
export async function escheatWalletAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("treasury");
  if (admin.role !== "SUPER_ADMIN") return { error: "Only the owner can escheat wallet funds." };
  if (!rateLimit(`escheat-wallet:${admin.id}`, 10, 60_000).ok) {
    return { error: "Too many escheats just now. Wait a moment and try again." };
  }
  const userId = String(formData.get("userId") ?? "").trim();
  const amountInput = String(formData.get("amount") ?? "").trim();
  const legalBasis = String(formData.get("legalBasis") ?? "").trim().slice(0, 1000);
  if (!userId) return { error: "No user specified." };
  if (legalBasis.length < 3) return { error: "Enter the legal basis for the escheat." };

  try {
    const r = await escheatUserWallet(userId, admin.id, { amountInput: amountInput || undefined, legalBasis });
    revalidatePath("/admin/players");
    revalidatePath("/admin");
    revalidatePath("/wallet");
    if (r.nothingToClaim) return { message: "No wallet balance to escheat." };
    return { message: `Escheated $${r.amount} from the wallet into yours.` };
  } catch (e) {
    if (e instanceof EscheatError) return { error: e.message };
    if (e instanceof InsufficientFundsError) return { error: "The wallet no longer holds those funds." };
    if (e instanceof MoneyError) return { error: e.message };
    throw e;
  }
}
