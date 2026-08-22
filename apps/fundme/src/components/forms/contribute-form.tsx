"use client";

import Link from "next/link";
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { contributeAction, type ContributeState } from "@/lib/actions/contribute";
import { formatMoney } from "@/lib/money";
import { SubmitButton } from "@/components/submit-button";
import type { RewardTierView } from "@/lib/campaigns";

const initial: ContributeState = {};
const QUICK = ["10", "25", "50", "100", "250"];

export function ContributeForm({
  campaignId,
  balance,
  tiers,
}: {
  campaignId: string;
  balance: string;
  tiers: RewardTierView[];
}) {
  const [state, action] = useActionState(contributeAction, initial);
  const [amount, setAmount] = useState("");
  const [optOut, setOptOut] = useState(false);
  const router = useRouter();

  // Refresh server components after a successful contribution so the header
  // wallet + this page's totals update in place. `state` is fresh each submit.
  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state, router]);

  const amountValid = /^\d+(\.\d{1,2})?$/.test(amount);
  const amountNum = Number(amount);
  const hasTiers = tiers.length > 0;
  const minTier = hasTiers ? tiers[0] : null; // tiers arrive ascending

  // The highest non-sold-out tier the amount qualifies for, which the server
  // auto-applies. We just preview it here; opting out claims nothing.
  const autoTier = amountValid
    ? [...tiers].reverse().find((t) => !t.soldOut && amountNum >= Number(t.minAmount)) ?? null
    : null;
  const reward = optOut ? null : autoTier;

  const valid = amountValid && amountNum >= 1;

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="campaignId" value={campaignId} />
      <input type="hidden" name="rewardTierId" value={optOut ? "none" : ""} />

      <div>
        <label className="gf-label" htmlFor="contrib-amount">
          Contribution amount
        </label>
        <div className="relative">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--gf-muted)]">$</span>
          <input
            id="contrib-amount"
            name="amount"
            inputMode="decimal"
            placeholder="25.00"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="gf-input pl-8!"
            autoComplete="off"
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {QUICK.map((v) => (
          <button key={v} type="button" onClick={() => setAmount(v)} className="gf-btn gf-btn-ghost text-sm px-3! py-1.5!">
            ${v}
          </button>
        ))}
      </div>

      {hasTiers && (
        <div className="gf-inset p-2.5 text-sm space-y-1.5">
          {reward ? (
            <div className="flex items-start gap-2">
              <span aria-hidden>🎁</span>
              <span>
                You&apos;ll receive <span className="font-semibold text-[var(--gf-primary-dark)]">{reward.title}</span>.
              </span>
            </div>
          ) : optOut ? (
            <span className="text-[var(--gf-muted)]">No reward will be claimed.</span>
          ) : (
            <span className="text-[var(--gf-muted)]">
              {minTier && <>Give ${formatMoney(minTier.minAmount)} or more to unlock a reward. </>}
              <a href="#rewards" className="gf-link">
                See rewards
              </a>
            </span>
          )}
          <label className="flex items-center gap-2 text-xs text-[var(--gf-muted)] cursor-pointer">
            <input type="checkbox" checked={optOut} onChange={(e) => setOptOut(e.target.checked)} />
            Don&apos;t claim a reward
          </label>
        </div>
      )}

      <div>
        <label className="gf-label" htmlFor="contrib-msg">
          Message (optional)
        </label>
        <textarea id="contrib-msg" name="message" rows={2} maxLength={500} className="gf-input" placeholder="Add a note of support..." />
      </div>

      <label className="flex items-center gap-2 text-sm cursor-pointer">
        <input type="checkbox" name="anonymous" />
        Contribute anonymously
      </label>

      {valid && (
        <p className="gf-inset p-3 text-sm text-[var(--gf-muted)]">
          The campaign receives 100% of your{" "}
          <span className="tabular-nums text-[var(--gf-text)]">${formatMoney(amount)}</span> gift.
        </p>
      )}

      <div className="flex items-center justify-between text-xs text-[var(--gf-muted)]">
        <span>
          Wallet balance: <span className="tabular-nums">${formatMoney(balance)}</span>
        </span>
        <Link href="/wallet" className="gf-link">
          Add funds
        </Link>
      </div>

      <SubmitButton variant="primary" className="w-full!" pendingLabel="Processing..." disabled={!valid}>
        {valid ? `Contribute $${formatMoney(amount)}` : "Contribute"}
      </SubmitButton>

      {state.error && (
        <p className="text-[var(--gf-danger)] text-sm">
          {state.error}{" "}
          {state.needsFunds && (
            <Link href="/wallet" className="gf-link">
              Go to wallet
            </Link>
          )}
        </p>
      )}
      {state.ok && state.message && <p className="text-[var(--gf-primary-dark)] text-sm">{state.message}</p>}
    </form>
  );
}
