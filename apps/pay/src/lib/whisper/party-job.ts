import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { dcapi } from "@/lib/dcapi/client";
import { resolveParty, isEliminated } from "./entity";

/**
 * Materialise party identity onto every posting, then resolve the names.
 *
 * Two jobs in one file because they are two halves of one idea: the grammar decides
 * WHO a row is about, and DCAPI decides whether that who is a real account.
 *
 * The write is batched over a keyset cursor rather than done as one statement, because
 * the grammar is TypeScript and has to be: the shapes are regular but the estate-name
 * membership test is a governed const the classifier also uses, and duplicating it in
 * SQL is how the two would eventually disagree about what counts as ours.
 */

const BATCH = 2000;
/** DCAPI allows roughly 300 lookups a minute. Half of it, so a backfill never competes
 *  with the money paths that share the same budget. */
const RESOLVE_PER_RUN = 150;
/**
 * Wall-clock ceiling for one resolve pass.
 *
 * The worker is single-instance and runs its jobs in sequence, so a job that takes as
 * long as it likes delays every other one behind it. A count cap alone does not bound
 * that: 150 lookups against a slow upstream is minutes, and ad ingest and money-op
 * reconcile are queued behind it. The backfill simply takes more passes.
 */
const RESOLVE_BUDGET_MS = 45_000;
/**
 * Bumped whenever the resolver's own behaviour changes.
 *
 * A miss recorded by an older resolver is not evidence that the name does not exist:
 * version 1 read the wrong response shape and wrote 20 real players off as misses,
 * permanently, because a recorded miss is never retried. Stamping the version into
 * `source` is what lets a fixed resolver reconsider its predecessor's verdicts without
 * re-asking about every name forever.
 */
const RESOLVER_VERSION = 2;
/** A miss goes stale eventually: a player can join and a firm can be created after we
 *  looked. Long enough that a genuinely absent name is not re-asked every day. */
const MISS_RETRY_DAYS = 30;

export interface PartySyncResult {
  scanned: number;
  written: number;
  parties: number;
  eliminated: number;
}

/** Write partyKey, entityKey and eliminated onto every posting that lacks them. */
export async function whisperPartySync(): Promise<PartySyncResult> {
  let cursor = 0n;
  let scanned = 0;
  let written = 0;
  let eliminated = 0;
  const seen = new Map<string, { display: string; kind: string; rows: number; gross: number; first: Date; last: Date }>();

  for (let guard = 0; guard < 200; guard++) {
    const rows = await prisma.$queryRaw<
      {
        id: string;
        postingId: bigint;
        cls: string;
        counterparty: string | null;
        memo: string | null;
        amount: string;
        settledAt: Date;
        priorParty: string | null;
        priorEntity: string | null;
        priorEliminated: boolean;
      }[]
    >`
      SELECT "id", "postingId", "class" AS cls, "counterparty", "memo", "amount"::text, "settledAt",
             "partyKey" AS "priorParty", "entityKey" AS "priorEntity", "eliminated" AS "priorEliminated"
      FROM "WhisperTxn"
      WHERE "postingId" > ${cursor}
      ORDER BY "postingId" ASC
      LIMIT ${BATCH}
    `;
    if (rows.length === 0) break;
    scanned += rows.length;
    cursor = rows[rows.length - 1].postingId;

    for (const r of rows) {
      const party = resolveParty(r.counterparty);
      const elim = isEliminated(r.cls, r.counterparty, r.memo);
      if (elim) eliminated++;

      // Only write when something actually changed. Rewriting every row on every run
      // would churn four indexed columns on the whole corpus every thirty minutes, and
      // WhisperTxn already has zero HOT updates because class, subclass, tradeKind and
      // classVersion are all indexed.
      const changed =
        r.priorParty !== (party?.partyKey ?? null) ||
        r.priorEntity !== (party?.entityKey ?? null) ||
        r.priorEliminated !== elim;
      if (changed) {
        await prisma.whisperTxn.update({
          where: { id: r.id },
          data: { partyKey: party?.partyKey ?? null, entityKey: party?.entityKey ?? null, eliminated: elim },
        });
        written++;
      }

      if (party) {
        const prev = seen.get(party.partyKey);
        const gross = Math.abs(Number(r.amount));
        seen.set(party.partyKey, {
          display: prev?.display ?? party.display,
          kind: party.kind,
          rows: (prev?.rows ?? 0) + 1,
          gross: (prev?.gross ?? 0) + gross,
          first: prev && prev.first < r.settledAt ? prev.first : r.settledAt,
          last: prev && prev.last > r.settledAt ? prev.last : r.settledAt,
        });
      }
    }
    if (rows.length < BATCH) break;
  }

  for (const [partyKey, v] of seen) {
    const existing = await prisma.whisperParty.findUnique({ where: { partyKey } });
    // Display names accumulate. A party the feed spells three ways is one party with
    // three spellings, and losing the alternatives makes a search for the one the
    // reader remembers return nothing.
    const names = [...new Set([...(existing?.displayNames ?? []), v.display])].slice(0, 20);
    await prisma.whisperParty.upsert({
      where: { partyKey },
      create: {
        partyKey,
        kind: v.kind,
        displayNames: names,
        firstSeenAt: v.first,
        lastSeenAt: v.last,
        rows: v.rows,
        gross: v.gross.toFixed(2),
      },
      update: {
        // The KIND may be upgraded by resolution, so a later PLAYER verdict is never
        // overwritten back to UNRESOLVED by a re-run of the grammar.
        kind: existing?.kind === "PLAYER" ? "PLAYER" : v.kind,
        displayNames: names,
        firstSeenAt: v.first,
        lastSeenAt: v.last,
        rows: v.rows,
        gross: v.gross.toFixed(2),
      },
    });
  }

  return { scanned, written, parties: seen.size, eliminated };
}

export interface PartyResolveResult {
  attempted: number;
  resolved: number;
  missed: number;
  remaining: number;
  /** True when the pass stopped on its time budget rather than on the count, so a slow
   *  upstream is visible as a fact rather than as a backfill that never finishes. */
  budgetHit: boolean;
}

/**
 * Ask DCAPI who each unresolved name is.
 *
 * Rate-limited to half the allowance and paged across runs, so the backfill finishes
 * in roughly seven minutes of worker time without ever competing with the money paths
 * that share the same budget.
 *
 * A miss is recorded as a miss. Leaving the row unresolved would make it retry
 * forever, and marking it resolved with a null uuid would assert an identity nobody
 * established.
 */
export async function whisperPartyResolve(): Promise<PartyResolveResult> {
  const staleMiss = new Date(Date.now() - MISS_RETRY_DAYS * 86_400_000);
  const pending = await prisma.whisperParty.findMany({
    where: {
      kind: { in: ["UNRESOLVED", "PLAYER"] },
      resolvedAccountId: null,
      OR: [
        { resolvedAt: null },
        // A miss recorded by an older resolver, or one old enough to be worth asking
        // again. Both are reconsidered; a fresh miss from the current resolver is not.
        { source: { not: `dcapi:miss:v${RESOLVER_VERSION}` }, resolvedAt: { not: null } },
        { resolvedAt: { lt: staleMiss } },
      ],
    },
    orderBy: { gross: "desc" },
    take: RESOLVE_PER_RUN,
  });

  let resolved = 0;
  let missed = 0;
  const deadline = Date.now() + RESOLVE_BUDGET_MS;
  for (const p of pending) {
    if (Date.now() > deadline) break;
    const name = p.displayNames[0] ?? p.partyKey;
    try {
      // The client returns an ENVELOPE, { data, rateLimit }, and the payload is flat:
      // { accountId, playerUuid, playerName }. Reading either level wrong makes every
      // lookup return undefined, and because a recorded miss is never retried the wrong
      // answer becomes permanent the moment it is written. Every working caller in the
      // estate destructures `data`, and now so does this one.
      const { data } = await dcapi.getAccountByPlayer({ name });
      const accountId = (data as { accountId?: number | null } | null)?.accountId ?? null;
      const playerUuid = (data as { playerUuid?: string | null } | null)?.playerUuid ?? null;
      if (accountId) {
        await prisma.whisperParty.update({
          where: { partyKey: p.partyKey },
          data: {
            kind: "PLAYER",
            resolvedAccountId: accountId,
            resolvedUuid: playerUuid,
            resolvedAt: new Date(),
            source: `dcapi:by-player:v${RESOLVER_VERSION}`,
          },
        });
        resolved++;
      } else {
        await prisma.whisperParty.update({
          where: { partyKey: p.partyKey },
          data: { resolvedAt: new Date(), source: `dcapi:miss:v${RESOLVER_VERSION}` },
        });
        missed++;
      }
    } catch {
      // A transport failure is not a miss. Leaving resolvedAt null means the next run
      // tries again, which is the correct outcome for an outage.
    }
  }

  const remaining = await prisma.whisperParty.count({
    where: { resolvedAccountId: null, OR: [{ resolvedAt: null }, { source: { not: `dcapi:miss:v${RESOLVER_VERSION}` } }] },
  });
  return {
    attempted: resolved + missed,
    resolved,
    missed,
    remaining,
    budgetHit: Date.now() > deadline && resolved + missed < pending.length,
  };
}

export { RESOLVE_PER_RUN, RESOLVE_BUDGET_MS, RESOLVER_VERSION, MISS_RETRY_DAYS };
