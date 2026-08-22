"use client";

import { useActionState, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { clsx } from "clsx";
import { useFormStatus } from "react-dom";
import { formatMoney } from "@/lib/money";
import { contributeGovReliefAction, type ContributeState } from "@/lib/actions/gov-relief";
import type { GovReliefSummary, GovReliefDonation } from "@/lib/gov-relief";

const initial: ContributeState = {};

/**
 * The home-page Government Relief card: one card that shows every department's
 * funding and lets a visitor give to a single department or split a gift evenly
 * across all of them, without leaving the page. Replaces the six separate campaign
 * cards. The amounts update after a successful contribution.
 */
export function GovReliefCard({
  summary,
  blurb,
  authed,
  signinHref,
}: {
  summary: GovReliefSummary;
  blurb: string;
  authed: boolean;
  signinHref: string;
}) {
  const router = useRouter();
  const [target, setTarget] = useState("split");
  const [state, action] = useActionState(async (prev: ContributeState, fd: FormData) => {
    const res = await contributeGovReliefAction(prev, fd);
    if (res.ok) router.refresh();
    return res;
  }, initial);

  // After a successful contribution the card re-renders with fresh totals; reset the
  // picker to the default split so the next gift starts clean.
  useEffect(() => {
    if (state.ok) setTarget("split");
  }, [state.ok]);

  return (
    <section className="gf-card overflow-hidden border-[var(--gf-accent)]">
      <div className="bg-[var(--gf-accent-soft)] px-5 py-4 border-b border-[var(--gf-border)]">
        <div className="flex items-center gap-2">
          <span className="gf-badge gf-badge-primary">Emergency drive</span>
          <h2 className="text-xl font-extrabold">Government Relief</h2>
        </div>
        <p className="mt-2 text-sm text-[var(--gf-muted)]">{blurb}</p>
        <p className="mt-2 text-sm font-semibold tabular-nums">
          ${formatMoney(summary.totalRaised)} raised across {summary.departments.length} departments
        </p>
        {summary.recent.length > 0 && <DonationTicker items={summary.recent} />}
      </div>

      <div className="grid gap-4 p-5 lg:grid-cols-[1.2fr_1fr]">
        {/* Per-department funding; click one to direct your gift to it. */}
        <div className="space-y-1.5">
          <button
            type="button"
            onClick={() => setTarget("split")}
            aria-pressed={target === "split"}
            className={clsx(
              "flex w-full items-center justify-between rounded-md border px-3 py-2 text-left text-sm transition-colors",
              target === "split"
                ? "border-[var(--gf-accent)] bg-[var(--gf-accent-soft)]"
                : "border-[var(--gf-border)] hover:border-[var(--gf-accent)]",
            )}
          >
            <span className="font-semibold">Split evenly across all departments</span>
          </button>
          {summary.departments.map((d) => (
            <button
              key={d.slug}
              type="button"
              onClick={() => setTarget(d.slug)}
              aria-pressed={target === d.slug}
              className={clsx(
                "flex w-full items-center justify-between gap-3 rounded-md border px-3 py-2 text-left transition-colors",
                target === d.slug
                  ? "border-[var(--gf-accent)] bg-[var(--gf-accent-soft)]"
                  : "border-[var(--gf-border)] hover:border-[var(--gf-accent)]",
              )}
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold">{d.dept}</span>
                <span className="text-xs text-[var(--gf-faint)]">
                  {d.backers.toLocaleString()} backer{d.backers === 1 ? "" : "s"}
                </span>
              </span>
              <span className="shrink-0 text-sm font-semibold tabular-nums">${formatMoney(d.raised)}</span>
            </button>
          ))}
        </div>

        {/* Contribute */}
        <div className="flex flex-col gap-2 rounded-md bg-[var(--gf-surface-2)] p-4">
          <span className="text-sm font-semibold">
            {target === "split"
              ? "Give to every department"
              : `Give to ${(summary.departments.find((d) => d.slug === target)?.dept ?? "the department").replace("Department of ", "")}`}
          </span>
          {authed ? (
            <form action={action} className="flex flex-col gap-2">
              <input type="hidden" name="target" value={target} />
              <label className="flex items-center gap-2">
                <span className="text-[var(--gf-muted)]">$</span>
                <input
                  name="amount"
                  inputMode="decimal"
                  required
                  placeholder="Amount"
                  className="gf-input"
                  aria-label="Contribution amount in dollars"
                />
              </label>
              <label className="flex items-center gap-2 text-xs text-[var(--gf-muted)]">
                <input type="checkbox" name="anonymous" /> Give anonymously
              </label>
              {state.error && (
                <p className="text-sm text-[var(--gf-danger)]">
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
              {state.ok && state.message && <p className="text-sm text-[var(--gf-primary)]">{state.message}</p>}
              <p className="text-xs text-[var(--gf-faint)]">
                Contributions forward to the government within seconds and cannot be refunded.
              </p>
              <SubmitButton />
            </form>
          ) : (
            <Link href={signinHref} className="gf-btn gf-btn-primary text-center">
              Sign in to contribute
            </Link>
          )}
        </div>
      </div>
    </section>
  );
}

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className="gf-btn gf-btn-primary">
      {pending ? "Sending" : "Contribute"}
    </button>
  );
}

/** A compact one-line ticker that cycles through recent gifts to the drive. */
function DonationTicker({ items }: { items: GovReliefDonation[] }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (items.length <= 1) return;
    const id = setInterval(() => setI((n) => (n + 1) % items.length), 3500);
    return () => clearInterval(id);
  }, [items.length]);
  const it = items[i % items.length];
  return (
    <p className="mt-1 truncate text-xs text-[var(--gf-faint)]" aria-live="polite">
      <span aria-hidden>💚 </span>
      {it.backer} gave ${formatMoney(it.amount)} to {it.dept}
    </p>
  );
}
