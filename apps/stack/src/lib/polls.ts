import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { isSiteAdmin } from "@/lib/rbac";
import type { Role, PollResultsVisibility, PollVoterVisibility } from "@/generated/prisma/enums";

export const POLL_RESULTS_VISIBILITY = ["PUBLIC", "AFTER_VOTE", "AFTER_CLOSE", "HIDDEN"] as const;
export const POLL_VOTER_VISIBILITY = ["ADMIN_ONLY", "AUTHOR", "PUBLIC"] as const;
export const MAX_POLLS_PER_POST = 10;
export const MAX_OPTIONS_PER_POLL = 15;

/**
 * Read layer for post polls. Produces per-viewer view models that already apply
 * the privacy rules, so neither the post page nor the widget has to reason about
 * who may see results or voter identities. The server never sends a tally or a
 * voter name the viewer is not allowed to see.
 */

export interface Viewer {
  id: string;
  role: Role;
}

export interface PollOptionView {
  id: string;
  label: string;
  voteCount: number; // 0 unless showResults is true
  selected: boolean; // the viewer holds a vote for this option
}

export interface PollVoterView {
  optionId: string;
  name: string;
  uuid: string | null;
}

export interface PollView {
  id: string;
  question: string;
  allowMultiple: boolean;
  closesAt: string | null;
  closed: boolean;
  totalVoters: number;
  options: PollOptionView[];
  hasVoted: boolean;
  canVote: boolean; // signed in and still open
  showResults: boolean;
  resultsHiddenReason: string | null;
  voters: PollVoterView[] | null; // per-option voter identities, only when permitted
}

// Site-admin check lives in rbac.ts now; re-exported so existing importers of
// "@/lib/polls" keep working.
export { isSiteAdmin };

function voterName(u: { displayName: string | null; name: string | null; minecraftLink: { playerName: string } | null }): string {
  return u.displayName?.trim() || u.minecraftLink?.playerName || u.name?.trim() || "Reader";
}

/** Polls for a post, shaped for `viewer` (null = signed out). `authorId` is the
 *  post's author, used for the author-only results / voter rules. `votingOpen` is
 *  false for non-published posts (a draft preview shows polls but can't be voted). */
export async function getPostPolls(
  postId: string,
  authorId: string,
  viewer: Viewer | null,
  votingOpen = true,
): Promise<PollView[]> {
  const polls = await prisma.poll.findMany({
    where: { postId },
    orderBy: { sortOrder: "asc" },
    include: { options: { orderBy: { sortOrder: "asc" } } },
  });
  if (polls.length === 0) return [];

  const isAuthor = !!viewer && viewer.id === authorId;
  const isAdmin = isSiteAdmin(viewer?.role);
  const privileged = isAuthor || isAdmin; // always sees aggregate results

  // The viewer's own selections across these polls.
  const myVotes = viewer
    ? await prisma.pollVote.findMany({
        where: { pollId: { in: polls.map((p) => p.id) }, voterId: viewer.id },
        select: { pollId: true, optionId: true },
      })
    : [];
  const mySelByPoll = new Map<string, Set<string>>();
  for (const v of myVotes) {
    const s = mySelByPoll.get(v.pollId) ?? new Set<string>();
    s.add(v.optionId);
    mySelByPoll.set(v.pollId, s);
  }

  const now = Date.now();
  const computed = polls.map((p) => {
    const closed = p.closesAt != null && p.closesAt.getTime() <= now;
    const sel = mySelByPoll.get(p.id) ?? new Set<string>();
    const hasVoted = sel.size > 0;

    let showResults: boolean;
    let resultsHiddenReason: string | null = null;
    if (privileged || p.resultsVisibility === "PUBLIC") showResults = true;
    else if (p.resultsVisibility === "AFTER_VOTE") {
      showResults = hasVoted;
      if (!showResults) resultsHiddenReason = "Vote to see the results.";
    } else if (p.resultsVisibility === "AFTER_CLOSE") {
      showResults = closed;
      if (!showResults) resultsHiddenReason = "Results show once the poll closes.";
    } else {
      showResults = false; // HIDDEN
      resultsHiddenReason = "The author has hidden the results.";
    }

    const canSeeVoters =
      showResults &&
      (p.voterVisibility === "PUBLIC" ||
        (p.voterVisibility === "AUTHOR" && privileged) ||
        (p.voterVisibility === "ADMIN_ONLY" && isAdmin));

    return { p, closed, sel, hasVoted, showResults, resultsHiddenReason, canSeeVoters };
  });

  // Load voter identities only for polls where this viewer may see them.
  const voterPollIds = computed.filter((c) => c.canSeeVoters).map((c) => c.p.id);
  const votersByPoll = new Map<string, PollVoterView[]>();
  if (voterPollIds.length > 0) {
    const rows = await prisma.pollVote.findMany({
      where: { pollId: { in: voterPollIds } },
      orderBy: { createdAt: "asc" },
      select: {
        pollId: true,
        optionId: true,
        voter: { select: { displayName: true, name: true, minecraftLink: { select: { playerName: true, uuid: true } } } },
      },
    });
    for (const r of rows) {
      const list = votersByPoll.get(r.pollId) ?? [];
      list.push({ optionId: r.optionId, name: voterName(r.voter), uuid: r.voter.minecraftLink?.uuid ?? null });
      votersByPoll.set(r.pollId, list);
    }
  }

  return computed.map(({ p, closed, sel, hasVoted, showResults, resultsHiddenReason, canSeeVoters }) => ({
    id: p.id,
    question: p.question,
    allowMultiple: p.allowMultiple,
    closesAt: p.closesAt ? p.closesAt.toISOString() : null,
    closed,
    totalVoters: p.voteCount,
    options: p.options.map((o) => ({
      id: o.id,
      label: o.label,
      voteCount: showResults ? o.voteCount : 0,
      selected: sel.has(o.id),
    })),
    hasVoted,
    canVote: votingOpen && !!viewer && !closed,
    showResults,
    resultsHiddenReason,
    voters: canSeeVoters ? votersByPoll.get(p.id) ?? [] : null,
  }));
}

// --- Authoring: validate + persist polls submitted with a post ---

export interface PollOptionDraft {
  id?: string;
  label: string;
}
export interface PollDraft {
  id?: string;
  question: string;
  allowMultiple: boolean;
  resultsVisibility: PollResultsVisibility;
  voterVisibility: PollVoterVisibility;
  closesAt: string | null;
  options: PollOptionDraft[];
}

/** Validate the editor's hidden `polls` JSON payload. Lenient about option shape
 *  (a bare string or a { id?, label } object), strict about the rules. */
export function parsePolls(raw: FormDataEntryValue | null): { ok: true; polls: PollDraft[] } | { ok: false; error: string } {
  if (raw == null || raw === "") return { ok: true, polls: [] };
  let arr: unknown;
  try {
    arr = JSON.parse(String(raw));
  } catch {
    return { ok: false, error: "Polls were malformed. Remove them and try again." };
  }
  if (!Array.isArray(arr)) return { ok: false, error: "Polls were malformed. Remove them and try again." };
  if (arr.length > MAX_POLLS_PER_POST) return { ok: false, error: `You can add up to ${MAX_POLLS_PER_POST} polls per post.` };

  const rv = new Set<string>(POLL_RESULTS_VISIBILITY);
  const vv = new Set<string>(POLL_VOTER_VISIBILITY);
  const polls: PollDraft[] = [];
  for (const item of arr) {
    const rec = (item ?? {}) as Record<string, unknown>;
    const question = String(rec.question ?? "").trim();
    if (!question) return { ok: false, error: "Each poll needs a question." };
    if (question.length > 300) return { ok: false, error: "A poll question must be 300 characters or fewer." };

    const resultsVisibility = String(rec.resultsVisibility ?? "AFTER_VOTE");
    const voterVisibility = String(rec.voterVisibility ?? "ADMIN_ONLY");
    if (!rv.has(resultsVisibility) || !vv.has(voterVisibility)) return { ok: false, error: "A poll has an invalid visibility setting." };

    const optsRaw = Array.isArray(rec.options) ? rec.options : [];
    const options: PollOptionDraft[] = [];
    for (const o of optsRaw) {
      const obj = (typeof o === "string" ? { label: o } : (o ?? {})) as Record<string, unknown>;
      const label = String(obj.label ?? "").trim();
      if (!label) continue;
      if (label.length > 200) return { ok: false, error: "A poll option must be 200 characters or fewer." };
      options.push({ id: typeof obj.id === "string" ? obj.id : undefined, label });
    }
    if (options.length < 2) return { ok: false, error: "Each poll needs at least 2 options." };
    if (options.length > MAX_OPTIONS_PER_POLL) return { ok: false, error: `A poll can have at most ${MAX_OPTIONS_PER_POLL} options.` };

    let closesAt: string | null = null;
    if (rec.closesAt) {
      const d = new Date(String(rec.closesAt));
      if (!Number.isNaN(d.getTime())) closesAt = d.toISOString();
    }
    if (resultsVisibility === "AFTER_CLOSE" && !closesAt) {
      return { ok: false, error: "Set a close date for a poll that shows results after it closes." };
    }

    polls.push({
      id: typeof rec.id === "string" ? rec.id : undefined,
      question,
      allowMultiple: !!rec.allowMultiple,
      resultsVisibility: resultsVisibility as PollResultsVisibility,
      voterVisibility: voterVisibility as PollVoterVisibility,
      closesAt,
      options,
    });
  }
  return { ok: true, polls };
}

/** Recompute a poll's denormalized counts from its votes (kept honest across edits). */
async function recomputePollCounts(pollId: string): Promise<void> {
  const grouped = await prisma.pollVote.groupBy({ by: ["optionId"], where: { pollId }, _count: { _all: true } });
  const byOption = new Map(grouped.map((g) => [g.optionId, g._count._all]));
  const opts = await prisma.pollOption.findMany({ where: { pollId }, select: { id: true } });
  for (const o of opts) await prisma.pollOption.update({ where: { id: o.id }, data: { voteCount: byOption.get(o.id) ?? 0 } });
  const voters = await prisma.pollVote.findMany({ where: { pollId }, select: { voterId: true }, distinct: ["voterId"] });
  await prisma.poll.update({ where: { id: pollId }, data: { voteCount: voters.length } });
}

/**
 * Persist a post's polls from validated drafts. Upserts by id so editing a label
 * or a setting keeps existing votes; polls and options the author removed are
 * deleted (their votes cascade). Counts are recomputed so they stay honest.
 */
export async function syncPostPolls(postId: string, polls: PollDraft[]): Promise<void> {
  const existing = await prisma.poll.findMany({ where: { postId }, include: { options: { select: { id: true } } } });
  const keepPollIds = new Set(polls.map((p) => p.id).filter(Boolean) as string[]);
  const removePolls = existing.filter((e) => !keepPollIds.has(e.id)).map((e) => e.id);
  if (removePolls.length) await prisma.poll.deleteMany({ where: { id: { in: removePolls } } });

  for (let i = 0; i < polls.length; i++) {
    const p = polls[i];
    const data = {
      question: p.question,
      allowMultiple: p.allowMultiple,
      resultsVisibility: p.resultsVisibility,
      voterVisibility: p.voterVisibility,
      closesAt: p.closesAt ? new Date(p.closesAt) : null,
      sortOrder: i,
    };
    const prior = p.id ? existing.find((e) => e.id === p.id) : undefined;
    let pollId: string;
    if (prior) {
      await prisma.poll.update({ where: { id: prior.id }, data });
      pollId = prior.id;
      const keepOpt = new Set(p.options.map((o) => o.id).filter(Boolean) as string[]);
      const removeOpt = prior.options.filter((o) => !keepOpt.has(o.id)).map((o) => o.id);
      if (removeOpt.length) await prisma.pollOption.deleteMany({ where: { id: { in: removeOpt } } });
      for (let j = 0; j < p.options.length; j++) {
        const o = p.options[j];
        if (o.id && prior.options.some((eo) => eo.id === o.id)) {
          await prisma.pollOption.update({ where: { id: o.id }, data: { label: o.label, sortOrder: j } });
        } else {
          await prisma.pollOption.create({ data: { pollId, label: o.label, sortOrder: j } });
        }
      }
    } else {
      const created = await prisma.poll.create({
        data: { postId, ...data, options: { create: p.options.map((o, j) => ({ label: o.label, sortOrder: j })) } },
        select: { id: true },
      });
      pollId = created.id;
    }
    await recomputePollCounts(pollId);
  }
}
