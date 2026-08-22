"use client";

import { useActionState } from "react";
import { addPassOptionAction, deletePassOptionAction, type PublicationFormState } from "@/lib/actions/publications";
import { formatMoney } from "@/lib/money";
import { SubmitButton } from "@/components/submit-button";
import { PriceInput } from "@/components/forms/price-input";
import type { PassOptionView } from "@/lib/publications";

const initial: PublicationFormState = {};

/** Prepaid-pass manager: existing passes (with delete) plus an add form. */
export function PassOptionForm({ publicationId, passes }: { publicationId: string; passes: PassOptionView[] }) {
  const [state, action] = useActionState(addPassOptionAction, initial);

  return (
    <div className="space-y-3">
      {passes.length > 0 && (
        <ul className="space-y-2">
          {passes.map((p) => (
            <li key={p.id} className="gf-inset p-2.5 flex items-center justify-between gap-3">
              <div className="min-w-0 text-sm">
                <span className="font-semibold">{p.name}</span>{" "}
                <span className="text-[var(--gf-muted)]">· {p.durationDays} days</span>{" "}
                <span className="text-[var(--gf-primary-dark)] tabular-nums">· ${formatMoney(p.price)}</span>
              </div>
              <DeletePassButton passOptionId={p.id} />
            </li>
          ))}
        </ul>
      )}

      <form action={action} className="gf-card p-3 space-y-2">
        <input type="hidden" name="publicationId" value={publicationId} />
        <div className="grid sm:grid-cols-3 gap-2">
          <input name="name" required minLength={2} maxLength={80} placeholder="Pass name (e.g. 30-day pass)" className="gf-input sm:col-span-1" autoComplete="off" />
          <input name="durationDays" inputMode="numeric" required placeholder="Days" className="gf-input" autoComplete="off" />
          <PriceInput name="price" required placeholder="Price" />
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <SubmitButton variant="primary" pendingLabel="Adding">
            Add pass
          </SubmitButton>
          <span className="text-xs text-[var(--gf-faint)]">A pass grants full access for its duration, then expires.</span>
        </div>
        {state.error && <p className="text-[var(--gf-danger)] text-sm">{state.error}</p>}
        {state.ok && state.message && <p className="text-[var(--gf-primary-dark)] text-sm">{state.message}</p>}
      </form>
    </div>
  );
}

function DeletePassButton({ passOptionId }: { passOptionId: string }) {
  return (
    <form action={deletePassOptionAction}>
      <input type="hidden" name="passOptionId" value={passOptionId} />
      <SubmitButton variant="plain" className="text-xs! px-2! py-1!">
        Remove
      </SubmitButton>
    </form>
  );
}
