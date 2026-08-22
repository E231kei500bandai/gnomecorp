"use client";

import { useActionState } from "react";
import { withdrawAdCreditAction, type WithdrawFormState } from "@/lib/actions/ads";
import { Money } from "@/components/ui";

/**
 * GnomeBeacon ad credit in the wallet: shows the available (uncommitted) balance and
 * lets the advertiser withdraw it to their linked in-game account. Credit committed to
 * a live campaign shows as locked; it returns to available when the campaign closes.
 */
export function BeaconWithdraw({
  available,
  locked = null,
  mcName = null,
}: {
  available: string;
  locked?: string | null;
  mcName?: string | null;
}) {
  const [state, action, pending] = useActionState<WithdrawFormState, FormData>(withdrawAdCreditAction, {});
  const has = Number(available) > 0;
  const lockedHas = locked !== null && Number(locked) > 0;

  return (
    <form action={action} className="gf-card p-4">
      <div className="text-xs text-[color:var(--gf-muted)]">GnomeBeacon ad credit</div>
      <div className="mt-0.5 text-2xl font-semibold">
        <Money amount={available} />
      </div>
      {lockedHas && (
        <div className="mt-0.5 text-[11px] text-[color:var(--gf-faint)]">
          <Money amount={locked} /> locked in campaigns
        </div>
      )}
      <p className="mt-2 text-xs text-[color:var(--gf-muted)]">
        Credit not committed to a campaign. Withdraws to{" "}
        <span className="font-medium text-[color:var(--gf-text)]">{mcName ?? "your linked in-game account"}</span>.
      </p>
      <div className="mt-3 flex gap-2">
        <input
          key={state.done ?? "amount"}
          name="amount"
          inputMode="decimal"
          placeholder="0.00"
          disabled={!has || pending}
          className="gf-input w-32"
        />
        <button type="submit" disabled={!has || pending} className="gf-btn gf-btn-primary">
          {pending ? "Withdrawing" : "Withdraw"}
        </button>
      </div>
      {state.error ? <p className="mt-2 text-xs text-[color:var(--gf-danger)]">{state.error}</p> : null}
      {state.done ? <p className="mt-2 text-xs text-[color:var(--gf-primary)]">{state.done}</p> : null}
    </form>
  );
}
