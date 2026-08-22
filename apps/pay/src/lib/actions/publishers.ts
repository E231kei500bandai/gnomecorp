"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { requireUser, requireAdmin, requireWrite } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { getViewerIdentity } from "@/lib/ads/viewer";
import { createPartnerApplication, activatePartner } from "@/lib/ads/publishers";
import { notifyPublisherPending } from "@/lib/ads/discord";
import type { AdminActionState } from "@/components/admin/forms";
import {
  resolvePlayerSelf,
  resolvePlayerName,
  resolveFirm,
  probeAccount,
  type PayoutKind,
  type ResolveResult,
} from "@/lib/ads/payout-destination";

/**
 * Self-serve publisher onboarding + payout-destination management. Anyone with a
 * linked MC account can apply to run GnomeBeacon ads. A payout destination is NEVER
 * a trusted typed number: it is resolved + verified (payout-destination.ts) to a
 * stable Treasury account id before it is stored. Routing to the owner's own linked
 * account is self-serve and immediate; routing to a firm is requested by the owner
 * and verified + approved by an admin (we cannot prove firm ownership).
 */

export interface PublisherFormState {
  error?: string;
  fieldErrors?: Record<string, string>;
}

export interface PayoutChangeState {
  ok?: string;
  error?: string;
}

const str = (fd: FormData, k: string) => {
  const v = (fd.get(k) as string | null)?.trim();
  return v && v.length > 0 ? v : undefined;
};

function revalidatePublisher(id: string): void {
  revalidatePath("/admin/ads/publishers");
  revalidatePath("/publishers");
  revalidatePath(`/publishers/${id}`);
}

// --- Applicant (self-serve) ---

export async function applyPublisherAction(
  _prev: PublisherFormState,
  formData: FormData,
): Promise<PublisherFormState> {
  await requireUser();
  const identity = await getViewerIdentity();
  if (!identity || !identity.mcUuid) {
    return { error: "Link a Minecraft account first. Publisher payouts are matched to your linked account." };
  }

  // One open application at a time, and a sane per-account ceiling, so the apply
  // action can't be looped to flood the review queue or squat slugs.
  const [openPending, ownedTotal] = await Promise.all([
    prisma.publisher.count({ where: { ownerIdentityId: identity.id, status: "PENDING" } }),
    prisma.publisher.count({ where: { ownerIdentityId: identity.id } }),
  ]);
  if (openPending >= 1) return { error: "You already have an application under review." };
  if (ownedTotal >= 20) return { error: "You've reached the limit of sites for one account. Get in touch if you need more." };

  const name = str(formData, "name");
  const baseUrl = str(formData, "baseUrl");
  const contactNote = str(formData, "contactNote") ?? null;
  const payoutDest = str(formData, "payoutDest") === "firm" ? "firm" : "player";
  const payoutFirm = str(formData, "payoutFirm");

  const fieldErrors: Record<string, string> = {};
  if (!name || name.length < 2) fieldErrors.name = "Enter your site's name.";
  else if (name.length > 80) fieldErrors.name = "Keep the name under 80 characters.";
  if (!baseUrl || !/^https?:\/\/.+\..+/i.test(baseUrl)) fieldErrors.baseUrl = "Enter your site's full URL, starting with https://";
  if (contactNote && contactNote.length > 500) fieldErrors.contactNote = "Keep it under 500 characters.";
  if (payoutDest === "firm" && !payoutFirm) fieldErrors.payoutFirm = "Enter the exact firm name to pay.";
  if (Object.keys(fieldErrors).length) return { error: "Please fix the highlighted fields.", fieldErrors };

  // Store the site's ORIGIN; the ad unit locks frame-ancestors to it.
  let origin: string;
  try {
    origin = new URL(baseUrl!).origin;
  } catch {
    return { error: "That site URL is not valid.", fieldErrors: { baseUrl: "Enter a valid URL" } };
  }

  // A requested firm is verified now so a typo is caught before review; the admin
  // re-verifies at approval (we can never prove the applicant owns the firm).
  let pendingPayoutFirm: string | null = null;
  if (payoutDest === "firm") {
    const r = await resolveFirm(payoutFirm!);
    if (!r.ok) return { error: r.error, fieldErrors: { payoutFirm: r.error } };
    pendingPayoutFirm = r.dest.label;
  }

  const publisher = await createPartnerApplication({
    ownerIdentityId: identity.id,
    name: name!,
    baseUrl: origin,
    // Display label of the default (player-self) destination; approval resolves the
    // real account from the owner's proven mcUuid, or from the requested firm.
    payoutRef: identity.mcName ?? "your linked account",
    pendingPayoutFirm,
    contactNote,
  });
  await notifyPublisherPending(publisher.name, origin);
  revalidatePath("/publishers");
  redirect(`/publishers/${publisher.id}`);
}

// --- Owner: manage the payout destination on a live publisher ---

async function loadOwned(id: string) {
  await requireUser();
  const identity = await getViewerIdentity();
  if (!identity) return null;
  const pub = await prisma.publisher.findUnique({ where: { id } });
  if (!pub || pub.ownerIdentityId !== identity.id) return null;
  return { pub, identity };
}

/**
 * Switch payouts to the owner's OWN linked account. Re-resolved from their proven
 * mcUuid and applied immediately (safe: it can only ever be their own account), and
 * it cancels any pending firm request.
 */
export async function changePayoutToSelfAction(
  _prev: PayoutChangeState,
  formData: FormData,
): Promise<PayoutChangeState> {
  const ctx = await loadOwned(String(formData.get("id") ?? ""));
  if (!ctx) return { error: "Not found." };
  if (!ctx.identity.mcUuid) return { error: "Link a Minecraft account first." };
  const r = await resolvePlayerSelf(ctx.identity.mcUuid);
  if (!r.ok) return { error: r.error };
  await prisma.publisher.update({
    where: { id: ctx.pub.id },
    data: { payoutKind: "PLAYER", payoutAccountId: r.dest.accountId, payoutRef: r.dest.label, pendingPayoutFirm: null },
  });
  revalidatePublisher(ctx.pub.id);
  return { ok: `Payouts now go to your account (${r.dest.label}).` };
}

/**
 * Request routing payouts to a firm. The live destination is unchanged; the request
 * is queued for admin verification + approval (we cannot prove firm ownership).
 */
export async function requestFirmPayoutAction(
  _prev: PayoutChangeState,
  formData: FormData,
): Promise<PayoutChangeState> {
  const ctx = await loadOwned(String(formData.get("id") ?? ""));
  if (!ctx) return { error: "Not found." };
  const firm = str(formData, "firm");
  if (!firm) return { error: "Enter the exact firm name." };
  const r = await resolveFirm(firm);
  if (!r.ok) return { error: r.error };
  await prisma.publisher.update({ where: { id: ctx.pub.id }, data: { pendingPayoutFirm: r.dest.label } });
  await notifyPublisherPending(`${ctx.pub.name} (firm payout change)`, ctx.pub.baseUrl ?? "");
  revalidatePublisher(ctx.pub.id);
  return { ok: `Requested payouts to firm "${r.dest.label}". An admin will verify it before it takes effect.` };
}

/** Owner cancels a still-pending firm request. */
export async function cancelPendingFirmAction(formData: FormData): Promise<void> {
  const ctx = await loadOwned(String(formData.get("id") ?? ""));
  if (!ctx) return;
  await prisma.publisher.update({ where: { id: ctx.pub.id }, data: { pendingPayoutFirm: null } });
  revalidatePublisher(ctx.pub.id);
}

// --- Admin: verification + approval ---

/**
 * Resolve-preview: the exact {kind, accountId, label} the server WILL freeze,
 * driven by the same resolvers the commit path uses, so an admin can confirm the
 * mapping before approving. `override` mirrors the approve form's optional override.
 */
export async function previewPayoutDestination(
  publisherId: string,
  override?: { mode: string; value: string; kind?: PayoutKind },
): Promise<ResolveResult> {
  await requireAdmin();
  const pub = await prisma.publisher.findUnique({ where: { id: publisherId } });
  if (!pub) return { ok: false, error: "Publisher not found." };
  if (override && override.mode) return resolveOverride(override);
  if (pub.pendingPayoutFirm) return resolveFirm(pub.pendingPayoutFirm);
  const owner = pub.ownerIdentityId
    ? await prisma.identity.findUnique({ where: { id: pub.ownerIdentityId }, select: { mcUuid: true } })
    : null;
  return owner?.mcUuid
    ? resolvePlayerSelf(owner.mcUuid)
    : { ok: false, error: "The applicant has no linked account to resolve." };
}

function resolveOverride(o: { mode: string; value: string; kind?: PayoutKind }): Promise<ResolveResult> {
  if (o.mode === "firm") return resolveFirm(o.value);
  if (o.mode === "player") return resolvePlayerName(o.value);
  if (o.mode === "account") return probeAccount(Number(o.value), o.kind ?? "FIRM");
  return Promise.resolve({ ok: false, error: "Unknown override type." });
}

export async function approvePublisherAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("ads");
  const id = String(formData.get("id") ?? "");
  const overrideMode = String(formData.get("overrideMode") ?? "").trim();
  const overrideValue = String(formData.get("overrideValue") ?? "").trim();
  const overrideKind: PayoutKind = formData.get("payoutKind") === "FIRM" ? "FIRM" : "PLAYER";
  const overrideNote = String(formData.get("overrideNote") ?? "").trim();

  const pub = await prisma.publisher.findUnique({ where: { id } });
  if (!pub) return { error: "Publisher not found." };
  if (pub.status === "ACTIVE") return { error: "Already active." };
  // A rejected application is terminal: never reactivate it through this path.
  if (pub.status === "REJECTED") return { error: "A rejected application is terminal." };

  // Reactivating a PAUSED publisher: re-resolve a player-self destination (the owner
  // may have relinked) so we never pay a stale account; otherwise reuse the verified
  // account already on file (e.g. an admin-approved firm).
  if (pub.status === "PAUSED") {
    let dest: { accountId: number; kind: PayoutKind; label: string } | null = null;
    if (pub.payoutKind === "PLAYER" && pub.ownerIdentityId) {
      const owner = await prisma.identity.findUnique({ where: { id: pub.ownerIdentityId }, select: { mcUuid: true } });
      if (owner?.mcUuid) {
        const r = await resolvePlayerSelf(owner.mcUuid);
        if (r.ok) dest = { accountId: r.dest.accountId, kind: "PLAYER", label: r.dest.label };
      }
    }
    if (!dest && pub.payoutAccountId > 0) {
      dest = { accountId: pub.payoutAccountId, kind: pub.payoutKind as PayoutKind, label: pub.payoutRef };
    }
    if (!dest) return { error: "Could not re-resolve the payout account on reactivation. Verify the owner's link." };
    await activatePartner(id, dest.accountId, dest.kind, dest.label);
    // activatePartner re-stamps the default partner hold; keep the configured delay.
    await prisma.publisher.update({ where: { id }, data: { payoutDelayHours: pub.payoutDelayHours } });
    await audit(admin.id, "publisher.reactivate", { publisherId: id, resolvedAccountId: dest.accountId, label: dest.label });
    revalidatePublisher(id);
    return { message: `Reactivated. Payouts to ${dest.label} (account ${dest.accountId}).` };
  }

  // PENDING approval. Decide the destination the server will actually freeze:
  //  - an admin override (any non-default account) needs a written justification and
  //    is resolved + verified + audited;
  //  - a requested firm (pendingPayoutFirm) is resolved + verified via the firm oracle;
  //  - otherwise the owner's own proven-linked account.
  let resolved: ResolveResult;
  const isOverride = overrideMode !== "";
  if (isOverride) {
    if (!overrideNote) return { error: "Paying a non-default account needs a written justification." };
    resolved = await resolveOverride({ mode: overrideMode, value: overrideValue, kind: overrideKind });
  } else if (pub.pendingPayoutFirm) {
    resolved = await resolveFirm(pub.pendingPayoutFirm);
  } else {
    const owner = pub.ownerIdentityId
      ? await prisma.identity.findUnique({ where: { id: pub.ownerIdentityId }, select: { mcUuid: true } })
      : null;
    resolved = owner?.mcUuid
      ? await resolvePlayerSelf(owner.mcUuid)
      : { ok: false, error: "The applicant has no linked account. Reject, or override with a verified account + justification." };
  }

  if (!resolved.ok) return { error: resolved.error };

  // Audit every override AND every firm destination -- any money leaving to something
  // other than the owner's own resolved player account -- matching the estate's
  // audited-money-movement convention.
  if (isOverride || resolved.dest.kind === "FIRM") {
    await audit(admin.id, isOverride ? "publisher.payout_override" : "publisher.payout_firm_approve", {
      publisherId: id,
      mode: isOverride ? overrideMode : "requested-firm",
      value: isOverride ? overrideValue : pub.pendingPayoutFirm ?? "",
      resolvedAccountId: resolved.dest.accountId,
      resolvedLabel: resolved.dest.label,
      kind: resolved.dest.kind,
      ...(isOverride ? { justification: overrideNote } : {}),
    });
  } else {
    await audit(admin.id, "publisher.approve", {
      publisherId: id,
      resolvedAccountId: resolved.dest.accountId,
      resolvedLabel: resolved.dest.label,
      kind: resolved.dest.kind,
    });
  }

  await activatePartner(id, resolved.dest.accountId, resolved.dest.kind, resolved.dest.label);
  revalidatePublisher(id);
  return { message: `Approved. Payouts to ${resolved.dest.label} (account ${resolved.dest.accountId}).` };
}

/**
 * Admin: suspend an ACTIVE publisher. Serving collapses to no-fill and payouts skip
 * it while PAUSED; earnings keep accruing. The note is REQUIRED and shown to the
 * owner on their dashboard, so write it to them, not about them.
 */
export async function suspendPublisherAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("ads");
  const id = String(formData.get("id") ?? "");
  const note = String(formData.get("note") ?? "").trim();
  if (!note) return { error: "Enter a note for the owner." };
  const pub = await prisma.publisher.findUnique({ where: { id }, select: { status: true } });
  if (!pub) return { error: "Publisher not found." };
  if (pub.status !== "ACTIVE") return { error: "Only an active publisher can be suspended." };
  await prisma.publisher.update({ where: { id }, data: { status: "PAUSED", reviewNote: note } });
  await audit(admin.id, "publisher.suspend", { publisherId: id, note });
  revalidatePublisher(id);
  return { message: "Suspended. The owner sees your note." };
}

/** Admin: edit a publisher's display name, site origin, or partner payout hold. */
export async function editPublisherAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("ads");
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const baseUrlInput = String(formData.get("baseUrl") ?? "").trim();
  const delayInput = String(formData.get("payoutDelayHours") ?? "").trim();

  const pub = await prisma.publisher.findUnique({ where: { id } });
  if (!pub) return { error: "Publisher not found." };
  if (pub.status === "REJECTED") return { error: "A rejected application is terminal." };

  if (name.length < 2 || name.length > 80) return { error: "Name must be 2 to 80 characters." };
  if (!/^https?:\/\/.+\..+/i.test(baseUrlInput)) return { error: "Site URL must start with https://" };
  let origin: string;
  try {
    origin = new URL(baseUrlInput).origin;
  } catch {
    return { error: "That site URL is not valid." };
  }
  const delay = Number(delayInput);
  if (!Number.isInteger(delay) || delay < 0 || delay > 168) return { error: "Payout hold must be 0 to 168 hours." };

  const changes: Record<string, { from: string | number | null; to: string | number }> = {};
  if (name !== pub.name) changes.name = { from: pub.name, to: name };
  if (origin !== pub.baseUrl) changes.baseUrl = { from: pub.baseUrl, to: origin };
  if (delay !== pub.payoutDelayHours) changes.payoutDelayHours = { from: pub.payoutDelayHours, to: delay };
  if (Object.keys(changes).length === 0) return { message: "No changes." };

  await prisma.publisher.update({ where: { id }, data: { name, baseUrl: origin, payoutDelayHours: delay } });
  await audit(admin.id, "publisher.edit", { publisherId: id, changes });
  revalidatePublisher(id);
  return { message: "Saved." };
}

/** Admin: verify + apply a firm-payout change an ACTIVE owner requested. */
export async function applyPendingFirmChangeAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("ads");
  const id = String(formData.get("id") ?? "");
  const pub = await prisma.publisher.findUnique({ where: { id } });
  if (!pub || !pub.pendingPayoutFirm) return { error: "No pending firm request." };
  const r = await resolveFirm(pub.pendingPayoutFirm);
  if (!r.ok) return { error: `Firm change not applied: ${r.error}` };
  await audit(admin.id, "publisher.payout_firm_change", {
    publisherId: id,
    firm: pub.pendingPayoutFirm,
    resolvedAccountId: r.dest.accountId,
    resolvedLabel: r.dest.label,
  });
  await prisma.publisher.update({
    where: { id },
    data: { payoutKind: "FIRM", payoutAccountId: r.dest.accountId, payoutRef: r.dest.label, pendingPayoutFirm: null, reviewNote: null },
  });
  revalidatePublisher(id);
  return { message: `Payouts now go to firm "${r.dest.label}" (account ${r.dest.accountId}).` };
}

/**
 * Admin: toggle whether a publisher is offered to advertisers in the campaign builder.
 * Hiding it only removes it from new campaigns (the picker + create/submit); existing
 * campaigns keep serving and paying out.
 */
export async function setPublisherListedAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("ads");
  const id = String(formData.get("id") ?? "");
  const listed = formData.get("listed") === "1";
  const pub = await prisma.publisher.findUnique({ where: { id }, select: { id: true } });
  if (!pub) return { error: "Publisher not found." };
  await prisma.publisher.update({ where: { id }, data: { listedForCampaigns: listed } });
  await audit(admin.id, "publisher.list", { publisherId: id, listed });
  revalidatePath("/admin/ads/publishers");
  revalidatePath("/ads/new");
  return { message: listed ? "Listed for new campaigns." : "Hidden from new campaigns." };
}

/** Admin: dismiss a pending firm request without applying it. */
export async function dismissPendingFirmAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("ads");
  const id = String(formData.get("id") ?? "");
  const pub = await prisma.publisher.findUnique({ where: { id } });
  if (!pub || !pub.pendingPayoutFirm) return { error: "No pending firm request." };
  await prisma.publisher.update({ where: { id }, data: { pendingPayoutFirm: null } });
  await audit(admin.id, "publisher.payout_firm_dismiss", { publisherId: id, firm: pub.pendingPayoutFirm });
  revalidatePublisher(id);
  return { message: "Firm request dismissed." };
}

/**
 * Admin: decline a PENDING application. PENDING-only by design: REJECTED is terminal
 * and payouts skip non-ACTIVE publishers, so rejecting a live publisher would strand
 * its accrued earnings. Suspend instead.
 */
export async function rejectPublisherAction(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const admin = await requireWrite("ads");
  const id = String(formData.get("id") ?? "");
  const note = String(formData.get("note") ?? "").trim() || "Not approved at this time.";
  const pub = await prisma.publisher.findUnique({ where: { id }, select: { status: true } });
  if (!pub) return { error: "Publisher not found." };
  if (pub.status !== "PENDING") return { error: "Only a pending application can be rejected. Suspend a live publisher instead." };
  await prisma.publisher.update({ where: { id }, data: { status: "REJECTED", reviewNote: note } });
  await audit(admin.id, "publisher.reject", { publisherId: id, note });
  revalidatePublisher(id);
  return { message: "Rejected." };
}
