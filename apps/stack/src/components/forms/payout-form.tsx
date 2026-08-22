"use client";

import { useActionState } from "react";
import { payoutAction, type PublicationFormState } from "@/lib/actions/publications";
import { formatMoney } from "@/lib/money";
import { SubmitButton } from "@/components/submit-button";

const initial: PublicationFormState = {};

export function PayoutForm({
  publicationId,
  escrow,
  payoutName,
  disabled,
}: {
  publicationId: string;
  escrow: string;
  payoutName: string | null;
  disabled?: boolean;
}) {
  const [state, action] = useActionState(payoutAction, initial);
  const has = Number(escrow) > 0 && !disabled;
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="publicationId" value={publicationId} />
      <div className="flex gap-2">
        <input
          key={escrow}
          name="amount"
          inputMode="decimal"
          placeholder="0.00"
          defaultValue={has ? escrow : undefined}
          onFocus={(e) => e.currentTarget.select()}
          className="gf-input"
          disabled={!has}
          autoComplete="off"
        />
        <SubmitButton variant="gold" pendingLabel="Sending" disabled={!has}>
          Pay out
        </SubmitButton>
      </div>
      <p className="text-xs text-[var(--gf-muted)]">
        Available: <span className="tabular-nums">${formatMoney(escrow)}</span>
        {payoutName ? ` · pays out to ${payoutName}` : ""}
      </p>
      {state.error && <p className="text-[var(--gf-danger)] text-sm">{state.error}</p>}
      {state.message && (
        <p className={`text-sm ${state.ok ? "text-[var(--gf-primary-dark)]" : "text-[var(--gf-danger)]"}`}>
          {state.message}
        </p>
      )}
    </form>
  );
}
