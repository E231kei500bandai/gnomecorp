import "@/lib/server-guard";
import { randomInt } from "node:crypto";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { env } from "@/lib/env";

/**
 * First-party Minecraft linking via a unique micro-deposit challenge.
 *
 * A signed-in user is asked to pay an exact, unique micro-amount to the GnomeBeacon
 * account in-game. The ad-deposit ingest (which already reads that account's feed)
 * spots the posting, reads its attested initiatorUuid (the real payer, from the
 * Treasury, not user input), matches the exact amount to an OPEN challenge, and
 * finalizes the canonical Identity link. The deposit becomes the linker's ad credit.
 *
 * Ported from GnomeStack's hardened verification.ts, rekeyed userId -> discordId and
 * decided against GnomePay's canonical Identity (no local MinecraftLink table).
 */

export const CHALLENGE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const AMOUNT_MIN_CENTS = 11; // $0.11
const AMOUNT_MAX_CENTS = 999; // $9.99

/** Window start for "a payment arrived recently but matched no code" on /link. */
export function strayPaymentCutoff(): Date {
  return new Date(Date.now() - CHALLENGE_TTL_MS);
}

export class LinkChallengeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "LinkChallengeError";
  }
}

export interface ActiveChallenge {
  id: string;
  amount: string; // "x.xx"
  expiresAt: Date;
  payAccountName: string; // "GnomeBeacon"
  payAccountId: number;
}

/** Flip past-due OPEN challenges to EXPIRED. Cheap; safe to call often. */
export async function expireStaleChallenges(): Promise<number> {
  const res = await prisma.linkChallenge.updateMany({
    where: { status: "OPEN", expiresAt: { lt: new Date() } },
    data: { status: "EXPIRED" },
  });
  return res.count;
}

async function isLinked(discordId: string): Promise<boolean> {
  const identity = await prisma.identity.findUnique({
    where: { discordId },
    select: { mcUuid: true, linkStatus: true },
  });
  return !!(identity?.mcUuid && identity.linkStatus === "ACTIVE");
}

/** The live OPEN challenge for a discord id, or null. Pure read (expiry runs in the worker). */
export async function getActiveChallenge(discordId: string): Promise<ActiveChallenge | null> {
  const c = await prisma.linkChallenge.findFirst({
    where: { discordId, status: "OPEN", expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
  });
  if (!c) return null;
  return {
    id: c.id,
    amount: c.amount.toString(),
    expiresAt: c.expiresAt,
    payAccountName: env.adsDepositAccountName(),
    payAccountId: env.adsDepositAccountId(),
  };
}

/** Begin (or return the existing) link challenge for a discord id. Idempotent: one OPEN per user. */
export async function startChallenge(discordId: string): Promise<ActiveChallenge> {
  if (await isLinked(discordId)) {
    throw new LinkChallengeError("ALREADY_LINKED", "This account is already linked to a Minecraft account.");
  }
  await expireStaleChallenges();
  const existing = await getActiveChallenge(discordId);
  if (existing) return existing;

  const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS);
  for (let attempt = 0; attempt < 8; attempt++) {
    const amount = await pickUniqueAmount();
    try {
      const created = await prisma.linkChallenge.create({
        data: { discordId, amount, expiresAt, status: "OPEN" },
      });
      return {
        id: created.id,
        amount: created.amount.toString(),
        expiresAt,
        payAccountName: env.adsDepositAccountName(),
        payAccountId: env.adsDepositAccountId(),
      };
    } catch (e) {
      // A concurrent start collided on a partial-unique index (amount or discord).
      if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") throw e;
      // If this discord now has an OPEN challenge (per-discord clash), return it
      // (idempotent, one OPEN per user); otherwise the amount clashed, so loop again.
      const now = await getActiveChallenge(discordId);
      if (now) return now;
    }
  }
  throw new LinkChallengeError("POOL_EXHAUSTED", "Could not start linking right now. Try again shortly.");
}

export async function cancelChallenge(discordId: string): Promise<void> {
  await prisma.linkChallenge.updateMany({
    where: { discordId, status: "OPEN" },
    data: { status: "CANCELLED" },
  });
}

/**
 * A 2dp amount not reserved by any active challenge. Round dollars (x.00) and halves
 * (x.50) are excluded: an unrelated player paying GnomeBeacon a plausible round amount
 * must never collide with someone's challenge and get mis-linked. Uniqueness is only
 * over currently-OPEN, non-expired challenges (expired amounts are recycled).
 */
async function pickUniqueAmount(): Promise<string> {
  const active = await prisma.linkChallenge.findMany({
    where: { status: "OPEN", expiresAt: { gt: new Date() } },
    select: { amount: true },
  });
  const used = new Set(active.map((a) => a.amount.toString()));
  for (let i = 0; i < 500; i++) {
    const cents = randomInt(AMOUNT_MIN_CENTS, AMOUNT_MAX_CENTS + 1);
    if (cents % 50 === 0) continue;
    const candidate = (cents / 100).toFixed(2);
    if (!used.has(candidate)) return candidate;
  }
  throw new LinkChallengeError("POOL_EXHAUSTED", "Too many pending link attempts right now. Try again shortly.");
}
