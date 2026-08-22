"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { startChallenge, cancelChallenge, strayPaymentCutoff, LinkChallengeError } from "@/lib/link/challenge";

async function viewerDiscordId(): Promise<string | null> {
  const user = await requireUser();
  const row = await prisma.user.findUnique({ where: { id: user.id }, select: { discordId: true } });
  return row?.discordId ?? null;
}

export interface StartLinkState {
  error?: string;
}

/** Start (or return the existing) first-party link challenge for the signed-in user. */
export async function startLinkAction(_prev: StartLinkState, _formData: FormData): Promise<StartLinkState> {
  const discordId = await viewerDiscordId();
  if (!discordId) return { error: "Sign in with Discord first." };
  try {
    await startChallenge(discordId);
  } catch (e) {
    if (!(e instanceof LinkChallengeError)) throw e;
    // ALREADY_LINKED: the refreshed page shows the linked state.
    if (e.code === "POOL_EXHAUSTED") return { error: e.message };
  }
  revalidatePath("/link");
  return {};
}

export async function cancelLinkAction(): Promise<void> {
  const discordId = await viewerDiscordId();
  if (discordId) await cancelChallenge(discordId);
  revalidatePath("/link");
}

export type LinkPollState = "waiting" | "linked" | "conflict" | "stray";

export interface LinkStatus {
  linked: boolean;
  mcName: string | null;
  state: LinkPollState;
}

/**
 * Poll target for the /link page. Besides the happy path (challenge finalized into a
 * canonical link) it surfaces the two failure modes the ingest leaves behind:
 *  - "conflict": the payment arrived but finalizeFirstPartyLink flagged an identity
 *    conflict instead of linking (the deposit is parked for an operator);
 *  - "stray": a recent payment matched no code (wrong amount) and is parked in the
 *    unmatched-deposit queue.
 */
export async function pollLinkStatus(): Promise<LinkStatus> {
  const discordId = await viewerDiscordId();
  if (!discordId) return { linked: false, mcName: null, state: "waiting" };

  const identity = await prisma.identity.findUnique({
    where: { discordId },
    select: { mcUuid: true, mcName: true, linkStatus: true },
  });
  if (identity?.mcUuid && identity.linkStatus === "ACTIVE") {
    return { linked: true, mcName: identity.mcName ?? null, state: "linked" };
  }

  const cutoff = strayPaymentCutoff();
  const conflict = await prisma.identityConflict.findFirst({
    where: { discordId, status: "OPEN", createdAt: { gte: cutoff } },
    select: { id: true },
  });
  if (conflict) return { linked: false, mcName: null, state: "conflict" };

  // Only call a parked deposit possibly-yours if it landed after this user's own
  // recent code was started; otherwise every unlinked visitor would see someone
  // else's deposit. Deposits from an already-linked player are a known advertiser's
  // unmatched queue (paid before linking a challenge existed), never a link attempt.
  const recentChallenge = await prisma.linkChallenge.findFirst({
    where: { discordId, createdAt: { gte: cutoff } },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  if (recentChallenge) {
    const strays = await prisma.adUnmatchedDeposit.findMany({
      where: { status: "OPEN", settledAt: { gte: recentChallenge.createdAt } },
      select: { initiatorUuid: true },
      take: 20,
    });
    if (strays.length > 0) {
      const uuids = [...new Set(strays.map((s) => s.initiatorUuid).filter((u): u is string => !!u))];
      const known = new Set(
        uuids.length
          ? (await prisma.identity.findMany({ where: { mcUuid: { in: uuids } }, select: { mcUuid: true } })).map(
              (i) => i.mcUuid,
            )
          : [],
      );
      if (strays.some((s) => !s.initiatorUuid || !known.has(s.initiatorUuid))) {
        return { linked: false, mcName: null, state: "stray" };
      }
    }
  }

  return { linked: false, mcName: null, state: "waiting" };
}
