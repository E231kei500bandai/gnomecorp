"use server";

import { revalidatePath } from "next/cache";
import { requireActiveUser } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { prisma } from "@/lib/db";
import { resolveUserId } from "@/lib/user-search";
import type { Tx } from "@/lib/ledger";
import { inviteMemberSchema, memberUpdateSchema } from "@/lib/validation";
import { getPublicationRole, canManageMembers } from "@/lib/permissions";
import { audit } from "@/lib/audit";
import { notify } from "@/lib/notifications";
import { displayNameOf } from "@/lib/name-style";

/**
 * Publication team actions: invite/respond/update/remove collaborators.
 * A member carries `revenueSharePct` (a flat % of net income, realized in the
 * ledger split in Phase C); the founder always keeps the residual. Σ of ACTIVE +
 * INVITED member shares is held ≤ 100 inside a transaction to avoid TOCTOU races.
 */

export interface MemberActionState {
  error?: string;
  ok?: boolean;
  message?: string;
}

/** Control-flow error carrying a user-facing message out of a transaction. */
class MemberError extends Error {}

/** Σ of ACTIVE + INVITED member shares (optionally excluding one row), inside a tx. */
async function sumSharesTx(tx: Tx, publicationId: string, excludeMemberId?: string): Promise<number> {
  const rows = await tx.publicationMember.findMany({
    where: {
      publicationId,
      status: { in: ["ACTIVE", "INVITED"] },
      ...(excludeMemberId ? { id: { not: excludeMemberId } } : {}),
    },
    select: { revenueSharePct: true },
  });
  return rows.reduce((acc, r) => acc + Number(r.revenueSharePct), 0);
}

const roleLabel = (r: string) => (r === "CO_OWNER" ? "co-owner" : "author");

/** Invite a collaborator by Minecraft name (founder/co-owner). */
export async function inviteMemberAction(_prev: MemberActionState, formData: FormData): Promise<MemberActionState> {
  const user = await requireActiveUser();
  if (!rateLimit(`member-invite:${user.id}`, 20, 60_000).ok) return { error: "Too many requests. Please wait a moment." };

  const publicationId = String(formData.get("publicationId") ?? "");
  const pub = await prisma.publication.findUnique({ where: { id: publicationId }, select: { slug: true, title: true, ownerId: true } });
  if (!pub) return { error: "Publication not found." };

  const ctx = await getPublicationRole(user.id, publicationId, user.role);
  if (!canManageMembers(ctx)) return { error: "You don't have permission to manage this publication's team." };

  const parsed = inviteMemberSchema.safeParse({
    playerName: formData.get("playerName"),
    role: formData.get("role"),
    revenueSharePct: formData.get("revenueSharePct") || "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the invite fields." };
  const d = parsed.data;
  const pct = d.revenueSharePct && d.revenueSharePct !== "" ? Number(d.revenueSharePct) : 0;

  // Resolve the invitee: a picked user id, or a typed Minecraft name / uuid
  // (public identifiers only). They must have an ACTIVE Minecraft link.
  const inviteeId = await resolveUserId(d.playerName, { publicOnly: true });
  if (!inviteeId) return { error: `No linked player matches "${d.playerName}". They need to sign in to Gnomestack and link their Minecraft account before you can invite them.` };
  const link = await prisma.minecraftLink.findFirst({
    where: { userId: inviteeId, status: "ACTIVE" },
    select: { userId: true, playerName: true },
  });
  if (!link) return { error: "That account has no linked Minecraft player." };
  if (link.userId === pub.ownerId) return { error: "The founder is already on the team." };

  try {
    await prisma.$transaction(async (tx) => {
      const existing = await tx.publicationMember.findUnique({
        where: { publicationId_userId: { publicationId, userId: link.userId } },
        select: { id: true, status: true },
      });
      if (existing && existing.status === "INVITED") throw new MemberError("That player already has a pending invitation.");
      if (existing && existing.status === "ACTIVE") throw new MemberError("That player is already on the team.");

      const others = await sumSharesTx(tx, publicationId, existing?.id);
      if (others + pct > 100) throw new MemberError(`That allocates ${(others + pct).toFixed(2)}%. Keep the team total at or below 100%.`);

      const data = { role: d.role, revenueSharePct: pct.toFixed(2), status: "INVITED" as const, invitedById: user.id };
      if (existing) await tx.publicationMember.update({ where: { id: existing.id }, data });
      else await tx.publicationMember.create({ data: { publicationId, userId: link.userId, ...data } });
    });
  } catch (e) {
    if (e instanceof MemberError) return { error: e.message };
    throw e;
  }

  await audit({ actorType: "USER", actorId: user.id, action: "publication.member_invited", targetType: "publication", targetId: publicationId, data: { invitee: link.playerName, role: d.role, pct } });
  await notify(link.userId, {
    type: "TEAM_INVITE",
    title: `You're invited to write for ${pub.title}`,
    body: `${roleLabel(d.role)}${pct > 0 ? ` · ${pct}% revenue share` : ""}`,
    href: "/dashboard",
  });
  revalidatePath(`/dashboard/${pub.slug}`);
  return { ok: true, message: `Invited ${link.playerName} as ${roleLabel(d.role)}.` };
}

/** Accept or decline a pending invitation (the invitee only). */
export async function respondInviteAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const memberId = String(formData.get("memberId") ?? "");
  const action = String(formData.get("action") ?? "");
  const member = await prisma.publicationMember.findUnique({
    where: { id: memberId },
    select: {
      userId: true,
      status: true,
      invitedById: true,
      publication: { select: { slug: true, title: true } },
      user: { select: { displayName: true, name: true, minecraftLink: { select: { playerName: true } } } },
    },
  });
  if (!member || member.userId !== user.id || member.status !== "INVITED") return;

  if (action === "ACCEPT") {
    await prisma.publicationMember.update({ where: { id: memberId }, data: { status: "ACTIVE" } });
    await audit({ actorType: "USER", actorId: user.id, action: "publication.member_accepted", targetType: "publicationMember", targetId: memberId });
    if (member.invitedById && member.invitedById !== user.id) {
      await notify(member.invitedById, {
        type: "INVITE_ACCEPTED",
        title: `${displayNameOf(member.user)} joined ${member.publication.title}`,
        body: "They accepted your invitation to collaborate.",
        href: `/dashboard/${member.publication.slug}`,
      });
    }
  } else if (action === "DECLINE") {
    await prisma.publicationMember.update({ where: { id: memberId }, data: { status: "REMOVED", revenueSharePct: "0" } });
    await audit({ actorType: "USER", actorId: user.id, action: "publication.member_declined", targetType: "publicationMember", targetId: memberId });
  } else return;

  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/${member.publication.slug}`);
}

/** Update a member's role and/or revenue share (founder/co-owner). Cannot touch the founder (no member row). */
export async function updateMemberAction(_prev: MemberActionState, formData: FormData): Promise<MemberActionState> {
  const user = await requireActiveUser();
  const memberId = String(formData.get("memberId") ?? "");
  const member = await prisma.publicationMember.findUnique({
    where: { id: memberId },
    select: { publicationId: true, status: true, publication: { select: { slug: true } } },
  });
  if (!member) return { error: "Member not found." };
  if (member.status === "REMOVED") return { error: "That member has been removed." };

  const ctx = await getPublicationRole(user.id, member.publicationId, user.role);
  if (!canManageMembers(ctx)) return { error: "You don't have permission to manage this publication's team." };

  const parsed = memberUpdateSchema.safeParse({
    role: formData.get("role") || undefined,
    revenueSharePct: formData.get("revenueSharePct") ?? "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the fields." };
  const d = parsed.data;
  const newPct = d.revenueSharePct === "" || d.revenueSharePct === undefined ? 0 : Number(d.revenueSharePct);

  try {
    await prisma.$transaction(async (tx) => {
      const others = await sumSharesTx(tx, member.publicationId, memberId);
      if (others + newPct > 100) throw new MemberError(`That allocates ${(others + newPct).toFixed(2)}%. Keep the team total at or below 100%.`);
      await tx.publicationMember.update({
        where: { id: memberId },
        data: { revenueSharePct: newPct.toFixed(2), ...(d.role ? { role: d.role } : {}) },
      });
    });
  } catch (e) {
    if (e instanceof MemberError) return { error: e.message };
    throw e;
  }

  await audit({ actorType: "USER", actorId: user.id, action: "publication.member_updated", targetType: "publicationMember", targetId: memberId, data: { role: d.role, pct: newPct } });
  revalidatePath(`/dashboard/${member.publication.slug}`);
  return { ok: true, message: "Member updated." };
}

/** Remove a collaborator (founder/co-owner). Keeps their row + accrued escrow; frees their share. */
export async function removeMemberAction(formData: FormData): Promise<void> {
  const user = await requireActiveUser();
  const memberId = String(formData.get("memberId") ?? "");
  const member = await prisma.publicationMember.findUnique({
    where: { id: memberId },
    select: { publicationId: true, publication: { select: { slug: true } } },
  });
  if (!member) return;
  const ctx = await getPublicationRole(user.id, member.publicationId, user.role);
  if (!canManageMembers(ctx)) return;

  await prisma.publicationMember.update({ where: { id: memberId }, data: { status: "REMOVED", revenueSharePct: "0" } });
  await audit({ actorType: "USER", actorId: user.id, action: "publication.member_removed", targetType: "publicationMember", targetId: memberId });
  revalidatePath(`/dashboard/${member.publication.slug}`);
}
