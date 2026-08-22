"use client";

import { useMemo, useState } from "react";
import { Field } from "@/components/forms/field";

const MAX_POLLS = 10;
const MAX_OPTIONS = 15;
const MIN_OPTIONS = 2;

interface InitialOption {
  id: string;
  label: string;
}
interface InitialPoll {
  id: string;
  question: string;
  allowMultiple: boolean;
  resultsVisibility: string;
  voterVisibility: string;
  closesAt: string | null;
  options: InitialOption[];
}

interface PollsBuilderProps {
  initialPolls?: InitialPoll[];
  /** Drops a [[poll:N]] marker into the body at the cursor (1-based). */
  onInsertToken: (index1Based: number) => void;
}

/** A draft option. `id` is present only for an option that already exists in the DB. */
interface OptionDraft {
  id?: string;
  label: string;
}
/** A draft poll. `id` is present only for a poll that already exists in the DB. */
interface PollDraft {
  id?: string;
  question: string;
  allowMultiple: boolean;
  resultsVisibility: string;
  voterVisibility: string;
  /** datetime-local display string ("YYYY-MM-DDTHH:mm"), zone-less. */
  closesAtLocal: string;
  options: OptionDraft[];
}

const RESULTS_OPTIONS: { value: string; label: string }[] = [
  { value: "PUBLIC", label: "Public" },
  { value: "AFTER_VOTE", label: "After voting" },
  { value: "AFTER_CLOSE", label: "After it closes" },
  { value: "HIDDEN", label: "Hidden" },
];
const VOTER_OPTIONS: { value: string; label: string }[] = [
  { value: "ADMIN_ONLY", label: "Only site admins (anonymous)" },
  { value: "AUTHOR", label: "Post author + admins" },
  { value: "PUBLIC", label: "Public voter list" },
];

/** ISO -> "YYYY-MM-DDTHH:mm" in the viewer's local zone (mirrors post-editor's toDatetimeLocal). */
function toDatetimeLocal(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

/** "YYYY-MM-DDTHH:mm" (browser local zone) -> ISO instant (mirrors post-editor's localToIso). */
function localToIso(local: string): string {
  if (!local) return "";
  const d = new Date(local);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

function draftFromInitial(p: InitialPoll): PollDraft {
  return {
    id: p.id,
    question: p.question,
    allowMultiple: p.allowMultiple,
    resultsVisibility: p.resultsVisibility,
    voterVisibility: p.voterVisibility,
    closesAtLocal: toDatetimeLocal(p.closesAt),
    options: p.options.map((o) => ({ id: o.id, label: o.label })),
  };
}

function newPoll(): PollDraft {
  return {
    question: "",
    allowMultiple: false,
    resultsVisibility: "AFTER_VOTE",
    voterVisibility: "ADMIN_ONLY",
    closesAtLocal: "",
    options: [{ label: "" }, { label: "" }],
  };
}

/** Shape one draft into the hidden-field payload the server validates. */
function serializeDraft(d: PollDraft) {
  const iso = localToIso(d.closesAtLocal);
  return {
    ...(d.id ? { id: d.id } : {}),
    question: d.question,
    allowMultiple: d.allowMultiple,
    resultsVisibility: d.resultsVisibility,
    voterVisibility: d.voterVisibility,
    closesAt: iso ? iso : null,
    options: d.options.map((o) => ({ ...(o.id ? { id: o.id } : {}), label: o.label })),
  };
}

export function PollsBuilder({ initialPolls, onInsertToken }: PollsBuilderProps) {
  const [polls, setPolls] = useState<PollDraft[]>(() => (initialPolls ?? []).map(draftFromInitial));

  const hiddenValue = useMemo(() => JSON.stringify(polls.map(serializeDraft)), [polls]);

  function updatePoll(index: number, patch: Partial<PollDraft>) {
    setPolls((prev) => prev.map((p, i) => (i === index ? { ...p, ...patch } : p)));
  }

  function updateOption(pollIndex: number, optIndex: number, label: string) {
    setPolls((prev) =>
      prev.map((p, i) =>
        i === pollIndex ? { ...p, options: p.options.map((o, j) => (j === optIndex ? { ...o, label } : o)) } : p,
      ),
    );
  }

  function addOption(pollIndex: number) {
    setPolls((prev) =>
      prev.map((p, i) =>
        i === pollIndex && p.options.length < MAX_OPTIONS ? { ...p, options: [...p.options, { label: "" }] } : p,
      ),
    );
  }

  function removeOption(pollIndex: number, optIndex: number) {
    setPolls((prev) =>
      prev.map((p, i) =>
        i === pollIndex && p.options.length > MIN_OPTIONS ? { ...p, options: p.options.filter((_, j) => j !== optIndex) } : p,
      ),
    );
  }

  function addPoll() {
    setPolls((prev) => (prev.length < MAX_POLLS ? [...prev, newPoll()] : prev));
  }

  function removePoll(index: number) {
    setPolls((prev) => prev.filter((_, i) => i !== index));
  }

  return (
    <div className="space-y-4">
      <input type="hidden" name="polls" value={hiddenValue} />

      {polls.length === 0 && (
        <p className="text-sm text-[var(--gf-faint)]">No polls yet. Add one to let readers vote inside this post.</p>
      )}

      {polls.map((poll, i) => {
        const requiresClose = poll.resultsVisibility === "AFTER_CLOSE";
        return (
          <div key={i} className="gf-card p-4 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <span className="gf-label mb-0!">Poll {i + 1}</span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => onInsertToken(i + 1)}
                  title={`Insert [[poll:${i + 1}]] at the cursor`}
                  className="text-xs gf-link"
                >
                  Insert into post
                </button>
                <button
                  type="button"
                  onClick={() => removePoll(i)}
                  className="text-xs font-medium text-[var(--gf-danger)] hover:underline"
                >
                  Remove poll
                </button>
              </div>
            </div>

            <Field label="Question">
              <input
                value={poll.question}
                onChange={(e) => updatePoll(i, { question: e.target.value })}
                maxLength={300}
                className="gf-input"
                placeholder="What should we cover next?"
              />
            </Field>

            <div>
              <label className="gf-label">Options</label>
              <div className="space-y-2">
                {poll.options.map((opt, j) => (
                  <div key={j} className="flex items-center gap-2">
                    <input
                      value={opt.label}
                      onChange={(e) => updateOption(i, j, e.target.value)}
                      maxLength={200}
                      className="gf-input"
                      placeholder={`Option ${j + 1}`}
                    />
                    <button
                      type="button"
                      onClick={() => removeOption(i, j)}
                      disabled={poll.options.length <= MIN_OPTIONS}
                      title={poll.options.length <= MIN_OPTIONS ? "A poll needs at least 2 options" : "Remove option"}
                      className="shrink-0 rounded-md border border-[var(--gf-border)] px-2 py-1 text-xs font-medium text-[var(--gf-muted)] transition-colors hover:text-[var(--gf-danger)] disabled:opacity-40 disabled:hover:text-[var(--gf-muted)]"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
              {poll.options.length < MAX_OPTIONS && (
                <button
                  type="button"
                  onClick={() => addOption(i)}
                  className="mt-2 inline-flex items-center gap-1 rounded-md border border-[var(--gf-border)] px-2 py-1 text-xs font-medium text-[var(--gf-muted)] transition-colors hover:text-[var(--gf-text)]"
                >
                  + Add option
                </button>
              )}
              <p className="text-xs text-[var(--gf-faint)] mt-1">2 to {MAX_OPTIONS} options.</p>
            </div>

            <label className="flex items-center gap-2 text-sm text-[var(--gf-text)]">
              <input
                type="checkbox"
                checked={poll.allowMultiple}
                onChange={(e) => updatePoll(i, { allowMultiple: e.target.checked })}
                className="h-4 w-4 accent-[var(--gf-primary)]"
              />
              Allow multiple selections
            </label>

            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Results visible">
                <select
                  value={poll.resultsVisibility}
                  onChange={(e) => updatePoll(i, { resultsVisibility: e.target.value })}
                  className="gf-input"
                >
                  {RESULTS_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="Who can see individual voters">
                <select
                  value={poll.voterVisibility}
                  onChange={(e) => updatePoll(i, { voterVisibility: e.target.value })}
                  className="gf-input"
                >
                  {VOTER_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <Field
              label={requiresClose ? "Close date (required)" : "Close date (optional)"}
              hint={
                requiresClose
                  ? "Required: results show once this poll closes, in your local time."
                  : "Leave blank to keep the poll open indefinitely. Uses your local time."
              }
            >
              <input
                type="datetime-local"
                value={poll.closesAtLocal}
                onChange={(e) => updatePoll(i, { closesAtLocal: e.target.value })}
                className="gf-input max-w-xs"
              />
            </Field>
          </div>
        );
      })}

      {polls.length < MAX_POLLS && (
        <button
          type="button"
          onClick={addPoll}
          className="gf-btn"
        >
          + Add poll
        </button>
      )}
    </div>
  );
}
