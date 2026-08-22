"use client";

import { useActionState } from "react";
import { startLinkAction, cancelLinkAction, reuseLinkAction, type LinkActionState } from "@/lib/actions/link";
import { SubmitButton } from "@/components/submit-button";

const initial: LinkActionState = {};

export function StartLinkForm() {
  const [state, action] = useActionState(startLinkAction, initial);
  return (
    <form action={action} className="space-y-2">
      <SubmitButton pendingLabel="Generating">Generate my verification amount</SubmitButton>
      {state.error && <p className="text-[var(--gf-danger)] text-xs">{state.error}</p>}
    </form>
  );
}

export function CancelLinkForm() {
  const [, action] = useActionState(cancelLinkAction, initial);
  return (
    <form action={action}>
      <SubmitButton variant="plain" className="text-[0.6rem]! py-1!">
        Cancel &amp; start over
      </SubmitButton>
    </form>
  );
}

export function ReuseLinkForm({ playerName }: { playerName: string }) {
  const [state, action] = useActionState(reuseLinkAction, initial);
  return (
    <form action={action} className="space-y-2">
      <SubmitButton pendingLabel="Linking">Reuse {playerName}</SubmitButton>
      {state.error && <p className="text-[var(--gf-danger)] text-xs">{state.error}</p>}
    </form>
  );
}
