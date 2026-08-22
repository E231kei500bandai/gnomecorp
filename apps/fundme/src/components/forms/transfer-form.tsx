"use client";

import { useActionState } from "react";
import { transferAction, type TransferState } from "@/lib/actions/wallet";
import { SubmitButton } from "@/components/submit-button";
import { PlayerNameInput } from "@/components/forms/player-name-input";

const initial: TransferState = {};

export function TransferForm({ disabled }: { disabled?: boolean }) {
  const [state, action] = useActionState(transferAction, initial);
  return (
    <form action={action} className="space-y-3">
      <div>
        <span className="mc-label">Recipient (Minecraft name or UUID)</span>
        <div className="mt-1">
          <PlayerNameInput name="recipient" placeholder="Name or UUID" disabled={disabled} />
        </div>
      </div>
      <div>
        <label className="mc-label" htmlFor="tr-amount">
          Amount
        </label>
        <input
          id="tr-amount"
          name="amount"
          inputMode="decimal"
          placeholder="0.00"
          className="mc-input mt-1"
          autoComplete="off"
          disabled={disabled}
        />
      </div>
      <SubmitButton pendingLabel="Sending..." disabled={disabled}>
        Send
      </SubmitButton>
      {state.error && <p className="text-redstone text-xs">{state.error}</p>}
      {state.message && (
        <p className={state.ok ? "text-emerald text-xs" : "text-redstone text-xs"}>{state.message}</p>
      )}
    </form>
  );
}
