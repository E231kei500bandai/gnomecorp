"use server";

import { revalidatePath } from "next/cache";
import { requireActiveUser } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { prisma } from "@/lib/db";
import { isSiteAdmin } from "@/lib/polls";

export interface VoteResult {
  ok: boolean;
  error?: string;
  selected: string[]; // option ids the viewer now holds
  counts: Record<string, number>; // optionId -> votes, only when the viewer may see results
  totalVoters: number;
  showResults: boolean;
}

const fail = (error: string): VoteResult => ({ ok: false, error, selected: [], counts: {}, totalVoters: 0, showResults: false });

/**
 * Cast / change / clear the signed-in user's vote on a poll. The client sends the
 * full desired set of option ids; the server reconciles against the current votes
 * (so changing a single-choice answer or toggling a multi-select is one call), then
 * returns the authoritative counts when the viewer is allowed to see them. Mirrors
 * setPostReactionAction: optimistic client, server is the source of truth.
 */
export async function votePollAction(formData: FormData): Promise<VoteResult> {
  const user = await requireActiveUser();
  if (!rateLimit(`poll-vote:${user.id}`, 40, 60_000).ok) return fail("Too many votes just now. Wait a moment.");

  const pollId = String(formData.get("pollId") ?? "");
  const raw = String(formData.get("optionIds") ?? "").trim();
  const desiredAll = raw ? raw.split(",").map((s) => s.trim()).filter(Boolean) : [];

  const poll = await prisma.poll.findUnique({
    where: { id: pollId },
    include: {
      options: { select: { id: true } },
      post: { select: { status: true, authorId: true, slug: true, publication: { select: { slug: true } } } },
    },
  });
  if (!poll) return fail("That poll no longer exists.");
  if (poll.post.status !== "PUBLISHED") return fail("This poll is not open for voting.");
  if (poll.closesAt && poll.closesAt.getTime() <= Date.now()) return fail("This poll has closed.");

  const valid = new Set(poll.options.map((o) => o.id));
  let desired = [...new Set(desiredAll.filter((id) => valid.has(id)))];
  if (!poll.allowMultiple && desired.length > 1) desired = [desired[0]]; // single choice: keep one

  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.pollVote.findMany({ where: { pollId, voterId: user.id }, select: { optionId: true } });
    const currentSet = new Set(current.map((v) => v.optionId));
    const desiredSet = new Set(desired);

    const toRemove = [...currentSet].filter((id) => !desiredSet.has(id));
    const toAdd = [...desiredSet].filter((id) => !currentSet.has(id));

    for (const optionId of toRemove) {
      await tx.pollVote.deleteMany({ where: { optionId, voterId: user.id } });
      await tx.pollOption.updateMany({ where: { id: optionId, voteCount: { gt: 0 } }, data: { voteCount: { decrement: 1 } } });
    }
    for (const optionId of toAdd) {
      // The unique (optionId, voterId) makes a duplicate create a no-op race-loser.
      await tx.pollVote.create({ data: { pollId, optionId, voterId: user.id } });
      await tx.pollOption.update({ where: { id: optionId }, data: { voteCount: { increment: 1 } } });
    }

    // Distinct-voter counter on the poll: flips only when the viewer crosses
    // between "no votes" and "some votes".
    const hadAny = currentSet.size > 0;
    const hasAny = desiredSet.size > 0;
    if (hadAny !== hasAny) {
      await tx.poll.updateMany({
        where: hasAny ? { id: pollId } : { id: pollId, voteCount: { gt: 0 } },
        data: { voteCount: { increment: hasAny ? 1 : -1 } },
      });
    }

    const fresh = await tx.poll.findUniqueOrThrow({
      where: { id: pollId },
      select: { voteCount: true, options: { select: { id: true, voteCount: true } } },
    });
    return { selected: desired, totalVoters: fresh.voteCount, options: fresh.options };
  });

  // Recompute result visibility for this viewer (e.g. AFTER_VOTE reveals now).
  const privileged = user.id === poll.post.authorId || isSiteAdmin(user.role);
  const closed = poll.closesAt != null && poll.closesAt.getTime() <= Date.now();
  const voted = result.selected.length > 0;
  const showResults =
    privileged ||
    poll.resultsVisibility === "PUBLIC" ||
    (poll.resultsVisibility === "AFTER_VOTE" && voted) ||
    (poll.resultsVisibility === "AFTER_CLOSE" && closed);

  const counts: Record<string, number> = {};
  if (showResults) for (const o of result.options) counts[o.id] = o.voteCount;

  revalidatePath(`/p/${poll.post.publication.slug}/${poll.post.slug}`);
  return { ok: true, selected: result.selected, counts, totalVoters: result.totalVoters, showResults };
}
