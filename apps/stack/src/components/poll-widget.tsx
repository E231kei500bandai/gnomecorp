"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { clsx } from "clsx";
import { McHead } from "@/components/mc-head";
import { votePollAction, type VoteResult } from "@/lib/actions/polls";
import type { PollView } from "@/lib/polls";

/**
 * Reader-facing poll. Mirrors PostReactions' optimistic pattern: a click updates
 * local state immediately and fires votePollAction with the FULL desired set of
 * option ids, then reconciles against the authoritative VoteResult the server
 * returns (selection, counts, totalVoters, showResults; the server is the source
 * of truth). No router.refresh(); the action revalidates the path itself.
 *
 * The server (src/lib/polls.ts + the action) has already applied every privacy
 * rule: vote counts are 0 and `voters` is null unless this viewer may see them,
 * and showResults may flip true after a vote reveals AFTER_VOTE results. The
 * widget only renders what it is handed.
 */
export function PollWidget({ poll, authed }: { poll: PollView; authed: boolean }) {
  // Local, optimistic mirrors of the server view. Initialised from the props the
  // server gated, then reconciled from each VoteResult.
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(poll.options.filter((o) => o.selected).map((o) => o.id)),
  );
  const [counts, setCounts] = useState<Record<string, number>>(
    () => Object.fromEntries(poll.options.map((o) => [o.id, o.voteCount])),
  );
  const [totalVoters, setTotalVoters] = useState(poll.totalVoters);
  const [showResults, setShowResults] = useState(poll.showResults);
  const [error, setError] = useState<string | null>(null);

  // selRef mirrors `selected` synchronously so rapid toggles compute the next
  // desired set off the true latest intent, not a stale render.
  const selRef = useRef<Set<string>>(selected);
  // Out-of-order guard: only the most recent request reconciles.
  const seq = useRef(0);

  function commit(next: Set<string>) {
    selRef.current = next;
    setSelected(new Set(next));

    const mySeq = ++seq.current;
    const fd = new FormData();
    fd.set("pollId", poll.id);
    fd.set("optionIds", [...next].join(","));
    void votePollAction(fd).then((res: VoteResult) => {
      if (mySeq !== seq.current) return; // a newer toggle supersedes this reconcile
      if (!res.ok) {
        setError(res.error ?? "Could not save your vote.");
        return;
      }
      setError(null);
      const authoritative = new Set(res.selected);
      selRef.current = authoritative;
      setSelected(authoritative);
      setTotalVoters(res.totalVoters);
      setShowResults(res.showResults);
      if (res.showResults) setCounts(res.counts);
    });
  }

  function toggle(optionId: string) {
    const prev = selRef.current;
    const next = new Set(prev);
    if (poll.allowMultiple) {
      if (next.has(optionId)) next.delete(optionId);
      else next.add(optionId);
    } else {
      // Single choice: clicking the held option clears it, else it replaces.
      if (next.has(optionId) && next.size === 1) next.clear();
      else {
        next.clear();
        next.add(optionId);
      }
    }
    commit(next);
  }

  const interactive = poll.canVote;
  const total = totalVoters;

  return (
    <div className="gf-card my-8 p-4 sm:p-5">
      <div className="space-y-1">
        <h3 className="gf-serif text-lg font-bold leading-snug">{poll.question}</h3>
        <PollMeta
          total={total}
          closed={poll.closed}
          allowMultiple={poll.allowMultiple}
        />
      </div>

      <div className="mt-4 space-y-2">
        {poll.options.map((o) => {
          const isSelected = selected.has(o.id);
          const count = showResults ? counts[o.id] ?? 0 : 0;
          const pct = showResults && total > 0 ? Math.round((count / total) * 100) : 0;
          return (
            <PollOption
              key={o.id}
              label={o.label}
              allowMultiple={poll.allowMultiple}
              selected={isSelected}
              showResults={showResults}
              count={count}
              pct={pct}
              interactive={interactive}
              onToggle={() => toggle(o.id)}
            />
          );
        })}
      </div>

      {error && (
        <p role="alert" className="mt-3 text-sm text-[var(--gf-primary)]">
          {error}
        </p>
      )}

      {!showResults && poll.resultsHiddenReason && (
        <p className="mt-3 text-sm text-[var(--gf-faint)]">{poll.resultsHiddenReason}</p>
      )}

      {poll.closed && <p className="mt-3 text-sm text-[var(--gf-faint)]">Poll closed.</p>}

      {!authed && !poll.closed && (
        <p className="mt-3 text-sm text-[var(--gf-muted)]">
          <Link href="/signin" className="gf-link font-semibold">
            Sign in to vote
          </Link>
        </p>
      )}

      {poll.voters && poll.voters.length > 0 && (
        <VoterList options={poll.options} voters={poll.voters} />
      )}
    </div>
  );
}

function PollMeta({
  total,
  closed,
  allowMultiple,
}: {
  total: number;
  closed: boolean;
  allowMultiple: boolean;
}) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--gf-faint)]">
      <span className="tabular-nums">
        {total.toLocaleString()} {total === 1 ? "vote" : "votes"}
      </span>
      {allowMultiple && (
        <>
          <span aria-hidden>·</span>
          <span>Multiple choice</span>
        </>
      )}
      {closed && (
        <>
          <span aria-hidden>·</span>
          <span>Closed</span>
        </>
      )}
    </p>
  );
}

function PollOption({
  label,
  allowMultiple,
  selected,
  showResults,
  count,
  pct,
  interactive,
  onToggle,
}: {
  label: string;
  allowMultiple: boolean;
  selected: boolean;
  showResults: boolean;
  count: number;
  pct: number;
  interactive: boolean;
  onToggle: () => void;
}) {
  // The label/results body is identical whether the row is a button (votable) or
  // a static div (closed / signed out). The bar only appears once results show.
  const body = (
    <>
      {showResults && (
        <span
          aria-hidden
          className={clsx(
            "absolute inset-y-0 left-0 rounded-[inherit] transition-[width] duration-300 motion-reduce:transition-none",
            selected ? "bg-[var(--gf-primary-soft)]" : "bg-[var(--gf-surface-2)]",
          )}
          style={{ width: `${pct}%` }}
        />
      )}
      <span className="relative flex w-full items-center gap-2">
        <Marker allowMultiple={allowMultiple} selected={selected} interactive={interactive} />
        <span className={clsx("min-w-0 flex-1 break-words", selected && "font-semibold")}>{label}</span>
        {showResults && (
          <span className="shrink-0 tabular-nums text-sm text-[var(--gf-muted)]">
            {pct}% <span className="text-[var(--gf-faint)]">({count.toLocaleString()})</span>
          </span>
        )}
      </span>
    </>
  );

  const shell =
    "relative flex w-full items-center overflow-hidden rounded-[var(--gf-radius-sm)] border px-3 py-2.5 text-left text-sm";

  if (!interactive) {
    return (
      <div
        className={clsx(
          shell,
          selected ? "border-[var(--gf-primary)]" : "border-[var(--gf-border-2)]",
        )}
      >
        {body}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onToggle}
      role={allowMultiple ? "checkbox" : "radio"}
      aria-checked={selected}
      className={clsx(
        shell,
        "transition-colors hover:border-[var(--gf-primary)]",
        selected ? "border-[var(--gf-primary)]" : "border-[var(--gf-border-2)]",
      )}
    >
      {body}
    </button>
  );
}

/** Radio dot (single choice) or checkbox tick (multiple choice). */
function Marker({
  allowMultiple,
  selected,
  interactive,
}: {
  allowMultiple: boolean;
  selected: boolean;
  interactive: boolean;
}) {
  // Non-interactive rows only paint a marker when this row is the viewer's pick,
  // so a static results view doesn't show empty radio/checkbox affordances.
  if (!interactive && !selected) return null;
  return (
    <span
      aria-hidden
      className={clsx(
        "grid h-4 w-4 shrink-0 place-items-center border",
        allowMultiple ? "rounded-[4px]" : "rounded-full",
        selected ? "border-[var(--gf-primary)] bg-[var(--gf-primary)] text-white" : "border-[var(--gf-border-2)]",
      )}
    >
      {selected &&
        (allowMultiple ? (
          <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 8.5l3.5 3.5L13 4.5" />
          </svg>
        ) : (
          <span className="h-1.5 w-1.5 rounded-full bg-white" />
        ))}
    </span>
  );
}

/** Collapsible "who voted" list, grouped by option. These identities are visible
 *  to this viewer only (the server already gated `poll.voters` to null otherwise). */
function VoterList({
  options,
  voters,
}: {
  options: PollView["options"];
  voters: NonNullable<PollView["voters"]>;
}) {
  const byOption = new Map<string, typeof voters>();
  for (const v of voters) {
    const list = byOption.get(v.optionId) ?? [];
    list.push(v);
    byOption.set(v.optionId, list);
  }

  return (
    <details className="mt-4 border-t border-[var(--gf-border)] pt-3">
      <summary className="cursor-pointer text-sm font-semibold text-[var(--gf-muted)] hover:text-[var(--gf-text)]">
        Voter list
        <span className="ml-1 font-normal text-[var(--gf-faint)]">(visible to you only)</span>
      </summary>
      <div className="mt-3 space-y-3">
        {options.map((o) => {
          const list = byOption.get(o.id);
          if (!list || list.length === 0) return null;
          return (
            <div key={o.id}>
              <p className="text-xs font-semibold text-[var(--gf-faint)]">{o.label}</p>
              <ul className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1.5">
                {list.map((v, i) => (
                  <li key={`${o.id}:${v.uuid ?? v.name}:${i}`} className="flex items-center gap-1.5 text-sm">
                    <McHead uuid={v.uuid} name={v.name} size={20} className="h-5 w-5" />
                    <span>{v.name}</span>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </details>
  );
}
