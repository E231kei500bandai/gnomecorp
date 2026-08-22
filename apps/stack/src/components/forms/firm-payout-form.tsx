"use client";

import { useActionState } from "react";
import { firmPayoutAction, type FirmPayoutState } from "@/lib/actions/wallet";
import { SubmitButton } from "@/components/submit-button";

const initial: FirmPayoutState = {};

export function FirmPayoutForm({ disabled }: { disabled?: boolean }) {
  const [state, action] = useActionState(firmPayoutAction, initial);
  return (
    <form action={action} className="space-y-3">
      <div>
        <label className="gf-label" htmlFor="fp-firm">
          Firm name (exact)
        </label>
        <input
          id="fp-firm"
          name="firmName"
          placeholder="e.g. GnomeCorp"
          className="gf-input mt-1"
          disabled={disabled}
          autoComplete="off"
        />
      </div>
      <div>
        <label className="gf-label" htmlFor="fp-amount">
          Amount to pay
        </label>
        <input
          id="fp-amount"
          name="amount"
          inputMode="decimal"
          placeholder="0.00"
          className="gf-input mt-1"
          disabled={disabled}
          autoComplete="off"
        />
      </div>
      <label className="flex items-start gap-2 text-xs text-[var(--gf-muted)]">
        <input type="checkbox" name="ack" className="mt-0.5 shrink-0" disabled={disabled} />
        <span>
          I understand the firm name is checked for existence only - we cannot prove who controls it -
          and that this payment is <strong>final</strong>: once sent it cannot be reversed, refunded, or
          supported.
        </span>
      </label>
      <SubmitButton variant="gold" pendingLabel="Sending" disabled={disabled}>
        Send payout to firm
      </SubmitButton>
      {state.error && <p className="text-[var(--gf-danger)] text-xs">{state.error}</p>}
      {state.message && (
        <p className={state.ok ? "text-[var(--gf-primary-dark)] text-xs" : "text-[var(--gf-danger)] text-xs"}>{state.message}</p>
      )}
    </form>
  );
}
