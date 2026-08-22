import "@/lib/server-guard";
import { randomInt } from "node:crypto";
import { prisma } from "@/lib/db";
import { LinkStatus, VerificationStatus } from "@/generated/prisma/enums";
import { env } from "@/lib/env";
import { roleForLinkedUuid } from "@/lib/roles";
import type { Tx } from "@/lib/ledger";

/**
 * Minecraft account linking via a unique micro-deposit.
 *
 * The user is asked to pay an exact, unique amount to GnomeCorp in-game. The
 * ingestion worker spots the incoming posting, reads its `initiatorUuid` (the
 * real payer), and finalizes the link. The deposited amount is then credited
 * to the user as their first deposit (handled in server/ingest.ts).
 *
 * Uniqueness of the challenge amount is enforced over the set of *active*
 * (PENDING, non-expired) verifications - expired amounts are recycled.
 */

export const VERIFICATION_TTL_MS = 30 * 60 * 1000; // 30 minutes

/** Window start for "a payment arrived recently but matched no code" on /link. */
export function strayPaymentCutoff(): Date {
  return new Date(Date.now() - VERIFICATION_TTL_MS);
}
const AMOUNT_MIN_CENTS = 11; // $0.11
const AMOUNT_MAX_CENTS = 999; // $9.99

export class VerificationError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "VerificationError";
  }
}

/** Flip any past-due PENDING challenges to EXPIRED. Cheap; safe to call often. */
export async function expireStaleVerifications(): Promise<number> {
  const res = await prisma.linkVerification.updateMany({
    where: { status: VerificationStatus.PENDING, expiresAt: { lt: new Date() } },
    data: { status: VerificationStatus.EXPIRED },
  });
  return res.count;
}

export interface ActiveChallenge {
  id: string;
  amount: string; // "x.xx"
  expiresAt: Date;
  firmName: string;
  firmAccountId: number;
}

export async function getActiveVerification(userId: string): Promise<ActiveChallenge | null> {
  await expireStaleVerifications();
  const v = await prisma.linkVerification.findFirst({
    where: { userId, status: VerificationStatus.PENDING, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
  });
  if (!v) return null;
  return {
    id: v.id,
    amount: v.amount.toString(),
    expiresAt: v.expiresAt,
    firmName: env.firmName(),
    firmAccountId: env.firmAccountId(),
  };
}

/** Begin (or return the existing) link challenge for a user. */
export async function startVerification(userId: string): Promise<ActiveChallenge> {
  const link = await prisma.minecraftLink.findUnique({ where: { userId } });
  if (link && link.status === LinkStatus.ACTIVE) {
    throw new VerificationError("ALREADY_LINKED", "This account is already linked to a Minecraft account.");
  }

  await expireStaleVerifications();

  const existing = await getActiveVerification(userId);
  if (existing) return existing;

  const amount = await pickUniqueAmount();
  const expiresAt = new Date(Date.now() + VERIFICATION_TTL_MS);
  const created = await prisma.linkVerification.create({
    data: { userId, amount, expiresAt, status: VerificationStatus.PENDING },
  });

  return {
    id: created.id,
    amount: created.amount.toString(),
    expiresAt,
    firmName: env.firmName(),
    firmAccountId: env.firmAccountId(),
  };
}

export async function cancelVerification(userId: string): Promise<void> {
  await prisma.linkVerification.updateMany({
    where: { userId, status: VerificationStatus.PENDING },
    data: { status: VerificationStatus.CANCELLED },
  });
}

/** Choose a 2dp amount not currently reserved by any active challenge. Round
 *  dollars (x.00) and halves (x.50) are excluded: an unrelated unlinked player
 *  paying the firm a plausible round amount must never collide with someone's
 *  challenge and get mis-linked to their account. */
async function pickUniqueAmount(): Promise<string> {
  const active = await prisma.linkVerification.findMany({
    where: { status: VerificationStatus.PENDING, expiresAt: { gt: new Date() } },
    select: { amount: true },
  });
  const used = new Set(active.map((a) => a.amount.toString()));

  for (let i = 0; i < 500; i++) {
    const cents = randomInt(AMOUNT_MIN_CENTS, AMOUNT_MAX_CENTS + 1);
    if (cents % 50 === 0) continue;
    const candidate = (cents / 100).toFixed(2);
    if (!used.has(candidate)) return candidate;
  }
  throw new VerificationError(
    "POOL_EXHAUSTED",
    "Too many pending verifications right now. Please try again shortly.",
  );
}

/**
 * Finalize a link inside an existing transaction: create the MinecraftLink and
 * mark the challenge RESOLVED. Caller (ingest) credits the deposit + records
 * the ProcessedPosting in the same tx.
 */
export async function finalizeLink(
  tx: Tx,
  params: { verificationId: string; userId: string; uuid: string; playerName: string; postingId: bigint },
): Promise<void> {
  // The Treasury name lookup can come back empty/null (an account whose name
  // didn't resolve). playerName is a required column, so never write null - fall
  // back to a short uuid stub. Guards both the admin reconcile + worker paths.
  const playerName = params.playerName?.trim() || params.uuid.slice(0, 8);
  await tx.minecraftLink.create({
    data: {
      userId: params.userId,
      uuid: params.uuid,
      playerName,
      status: LinkStatus.ACTIVE,
    },
  });
  await tx.linkVerification.update({
    where: { id: params.verificationId },
    data: {
      status: VerificationStatus.RESOLVED,
      resolvedUuid: params.uuid,
      resolvedName: playerName,
      depositPostingId: params.postingId,
    },
  });

  // Auto-grant the env-rooted role (SUPER_ADMIN > ADMIN) to allowlisted accounts.
  const grantedRole = roleForLinkedUuid(params.uuid);
  if (grantedRole) {
    await tx.user.update({ where: { id: params.userId }, data: { role: grantedRole } });
  }
}
