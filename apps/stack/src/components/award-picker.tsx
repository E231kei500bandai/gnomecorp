"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { clsx } from "clsx";
import { Emoji } from "@/components/emoji";
import { SubmitButton } from "@/components/submit-button";
import {
  AWARD_BY_KEY,
  AWARD_CATALOG,
  AWARD_TIERS,
  CUSTOM_AWARD_EMOJI,
  CUSTOM_AWARD_KEY,
  CUSTOM_TIP_MAX,
  CUSTOM_TIP_MIN,
} from "@/lib/awards/catalog";
import { sendAwardAction, type AwardState } from "@/lib/actions/awards";

const initial: AwardState = {};
const fmt = (n: number) => n.toLocaleString("en-US");

/** Modal for choosing and sending an award (tip) on a post. */
export function AwardPicker({ postId, onClose, onSent }: { postId: string; onClose: () => void; onSent: () => void }) {
  const [selected, setSelected] = useState<string | null>(null); // a catalog key or "custom"
  const [custom, setCustom] = useState("");

  const [state, action] = useActionState(async (prev: AwardState, fd: FormData) => {
    const res = await sendAwardAction(prev, fd);
    if (res.ok) onSent();
    return res;
  }, initial);

  const isCustom = selected === CUSTOM_AWARD_KEY;
  const customValid = /^\d+(\.\d{1,2})?$/.test(custom.trim()) && Number(custom) >= CUSTOM_TIP_MIN && Number(custom) <= CUSTOM_TIP_MAX;
  const canSubmit = selected != null && (!isCustom || customValid);
  const selectedAmount = isCustom ? (custom.trim() || "0") : (AWARD_BY_KEY.get(selected ?? "")?.price ?? "0");

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Send an award"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="gf-card flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-b-none sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-[var(--gf-border)] px-5 py-3">
          <h2 className="gf-serif text-lg font-bold">Send an award</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-xl leading-none text-[var(--gf-faint)] hover:text-[var(--gf-text)]">
            ×
          </button>
        </div>

        {state.ok ? (
          <div className="flex flex-col items-center gap-4 px-6 py-10 text-center">
            <span className="text-5xl">
              <Emoji e={AWARD_BY_KEY.get(selected ?? "")?.emoji ?? CUSTOM_AWARD_EMOJI} />
            </span>
            <p className="text-sm text-[var(--gf-muted)]">{state.message}</p>
            <button type="button" onClick={onClose} className="gf-btn gf-btn-primary">
              Done
            </button>
          </div>
        ) : (
          <form action={action} className="flex min-h-0 flex-1 flex-col">
            <input type="hidden" name="postId" value={postId} />
            <input type="hidden" name="awardKey" value={selected ?? ""} />

            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              <p className="mb-3 text-sm text-[var(--gf-muted)]">The full amount goes to the author.</p>

              {AWARD_TIERS.map((tier) => (
                <div key={tier} className="mb-4">
                  <div className="mb-1.5 text-xs font-semibold text-[var(--gf-faint)] tabular-nums">${fmt(tier)}</div>
                  <div className="grid grid-cols-5 gap-2 sm:grid-cols-6">
                    {AWARD_CATALOG.filter((a) => Number(a.price) === tier).map((a) => (
                      <button
                        key={a.key}
                        type="button"
                        onClick={() => setSelected(a.key)}
                        aria-pressed={selected === a.key}
                        title={`$${fmt(tier)}`}
                        className={clsx(
                          "flex aspect-square items-center justify-center rounded-lg border text-2xl transition-colors",
                          selected === a.key
                            ? "border-[var(--gf-accent)] bg-[var(--gf-accent-soft)]"
                            : "border-[var(--gf-border)] hover:border-[var(--gf-accent)] hover:bg-[var(--gf-surface-2)]",
                        )}
                      >
                        <Emoji e={a.emoji} />
                      </button>
                    ))}
                  </div>
                </div>
              ))}

              <div className="mb-4 border-t border-[var(--gf-border)] pt-4">
                <button
                  type="button"
                  onClick={() => setSelected(CUSTOM_AWARD_KEY)}
                  aria-pressed={isCustom}
                  className={clsx(
                    "flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm font-semibold transition-colors",
                    isCustom ? "border-[var(--gf-accent)] bg-[var(--gf-accent-soft)]" : "border-[var(--gf-border)] hover:border-[var(--gf-accent)]",
                  )}
                >
                  <span className="text-2xl">
                    <Emoji e={CUSTOM_AWARD_EMOJI} />
                  </span>
                  Custom amount
                </button>
                {isCustom && (
                  <div className="mt-2 flex items-center gap-2">
                    <span className="text-[var(--gf-muted)]">$</span>
                    <input
                      name="amount"
                      inputMode="decimal"
                      autoFocus
                      value={custom}
                      onChange={(e) => setCustom(e.target.value)}
                      placeholder={`${CUSTOM_TIP_MIN} to ${fmt(CUSTOM_TIP_MAX)}`}
                      className="gf-input w-40"
                      aria-label="Custom tip amount in dollars"
                    />
                  </div>
                )}
              </div>

              <label className="mb-2 block">
                <span className="mb-1 block text-xs font-semibold text-[var(--gf-faint)]">Message (optional)</span>
                <textarea name="message" rows={2} maxLength={280} placeholder="Say something to the author" className="gf-input" />
              </label>

              <label className="flex items-center gap-2 text-sm text-[var(--gf-muted)]">
                <input type="checkbox" name="private" />
                Send privately. The author still sees your name; the public does not.
              </label>
            </div>

            <div className="border-t border-[var(--gf-border)] px-5 py-3">
              {state.error && (
                <p className="mb-2 text-sm text-[var(--gf-danger)]">
                  {state.error}
                  {state.needsFunds && (
                    <>
                      {" "}
                      <Link href="/wallet" className="gf-link">
                        Add funds
                      </Link>
                    </>
                  )}
                </p>
              )}
              <p className="mb-2 text-xs text-[var(--gf-faint)]">This leaves your wallet now and cannot be reversed.</p>
              <div className="flex items-center justify-end gap-2">
                <button type="button" onClick={onClose} className="gf-btn">
                  Cancel
                </button>
                <SubmitButton variant="gold" disabled={!canSubmit} pendingLabel="Sending">
                  {canSubmit ? `Send $${fmt(Number(selectedAmount))}` : "Send"}
                </SubmitButton>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
