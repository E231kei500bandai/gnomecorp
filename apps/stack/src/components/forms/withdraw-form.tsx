"use client";

import { useActionState } from "react";
import { withdrawAction, type WithdrawState } from "@/lib/actions/wallet";
import { SubmitButton } from "@/components/submit-button";

const initial: WithdrawState = {};

export function WithdrawForm({ disabled, balance }: { disabled?: boolean; balance?: string }) {
  const [state, action] = useActionState(withdrawAction, initial);
  // Pre-fill the full balance so "withdraw all" is a single click; focusing
  // selects it so any keystroke replaces it. Keyed on balance so it re-fills
  // after a withdrawal/deposit changes the balance.
  const prefill = balance && Number(balance) > 0 ? balance : undefined;
  return (
    <form action={action} className="space-y-3">
      <div>
        <label className="gf-label" htmlFor="wd-amount">
          Amount to withdraw
        </label>
        <input
          key={prefill ?? "empty"}
          id="wd-amount"
          name="amount"
          inputMode="decimal"
          placeholder="0.00"
          defaultValue={prefill}
          onFocus={(e) => e.currentTarget.select()}
          className="gf-input mt-1"
          disabled={disabled}
          autoComplete="off"
        />
      </div>
      <SubmitButton variant="gold" pendingLabel="Sending" disabled={disabled}>
        Withdraw to Minecraft
      </SubmitButton>
      {state.error && <p className="text-[var(--gf-danger)] text-xs">{state.error}</p>}
      {state.message && (
        <p className={state.ok ? "text-[var(--gf-primary-dark)] text-xs" : "text-[var(--gf-danger)] text-xs"}>{state.message}</p>
      )}
    </form>
  );
}
