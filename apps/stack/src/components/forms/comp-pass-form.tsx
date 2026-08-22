"use client";

import { useActionState } from "react";
import { compPassAction, type PublicationFormState } from "@/lib/actions/publications";
import { PlayerNameInput } from "@/components/forms/player-name-input";
import { SubmitButton } from "@/components/submit-button";

const initial: PublicationFormState = {};

/** Grant a reader a free pass (contest winner, quoted source). Access-granting
 *  only - no money moves and no prices change. */
export function CompPassForm({ publicationId }: { publicationId: string }) {
  const [state, action] = useActionState(compPassAction, initial);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="publicationId" value={publicationId} />
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex-1 min-w-[12rem]">
          <label className="gf-label">Reader</label>
          <PlayerNameInput name="recipient" variant="adm" placeholder="Minecraft name" />
        </div>
        <div>
          <label className="gf-label">Days</label>
          <input name="days" inputMode="numeric" defaultValue="7" className="gf-input w-20" autoComplete="off" />
        </div>
        <SubmitButton variant="plain" pendingLabel="Granting">
          Grant free pass
        </SubmitButton>
      </div>
      {state.error && <p className="text-[var(--gf-danger)] text-sm">{state.error}</p>}
      {state.ok && state.message && <p className="text-[var(--gf-primary-dark)] text-sm">{state.message}</p>}
    </form>
  );
}
