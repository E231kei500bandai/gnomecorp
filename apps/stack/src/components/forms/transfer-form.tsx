"use client";

import { useActionState } from "react";
import { transferAction, type TransferState } from "@/lib/actions/wallet";
import { SubmitButton } from "@/components/submit-button";
import { PlayerNameInput } from "@/components/forms/player-name-input";

const initial: TransferState = {};

export function TransferForm({ disabled }: { disabled?: boolean }) {
  const [state, action] = useActionState(transferAction, initial);
  return (
    <form
      action={action}
      onSubmit={(e) => {
        const fd = new FormData(e.currentTarget);
        const amount = String(fd.get("amount") ?? "").trim();
        const to = String(fd.get("recipient") ?? "").trim();
        if (!window.confirm(`Send $${amount || "?"} to ${to || "this player"}? Transfers can't be reversed.`)) e.preventDefault();
      }}
      className="space-y-3"
    >
      <div>
        <span className="gf-label">Recipient (Minecraft name or UUID)</span>
        <div className="mt-1">
          <PlayerNameInput name="recipient" placeholder="Name or UUID" disabled={disabled} />
        </div>
      </div>
      <div>
        <label className="gf-label" htmlFor="tr-amount">
          Amount
        </label>
        <input
          id="tr-amount"
          name="amount"
          inputMode="decimal"
          placeholder="0.00"
          className="gf-input mt-1"
          autoComplete="off"
          disabled={disabled}
        />
      </div>
      <SubmitButton pendingLabel="Sending" disabled={disabled}>
        Send
      </SubmitButton>
      {state.error && <p className="text-[var(--gf-danger)] text-xs">{state.error}</p>}
      {state.message && (
        <p className={state.ok ? "text-[var(--gf-primary-dark)] text-xs" : "text-[var(--gf-danger)] text-xs"}>{state.message}</p>
      )}
    </form>
  );
}
