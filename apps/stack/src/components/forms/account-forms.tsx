"use client";

import { useActionState } from "react";
import { unlinkMinecraftAction, deleteAccountAction, type AccountActionState } from "@/lib/actions/account";
import { SubmitButton } from "@/components/submit-button";

const initial: AccountActionState = {};

export function UnlinkMinecraftForm({ playerName }: { playerName: string }) {
  const [state, action] = useActionState(unlinkMinecraftAction, initial);
  return (
    <form action={action} className="space-y-1">
      <SubmitButton
        variant="plain"
        className="text-sm!"
        pendingLabel="Unlinking"
        confirm={`Unlink ${playerName}? Your wallet balance stays, but deposits stop crediting and withdrawals need a relink.`}
      >
        Unlink Minecraft
      </SubmitButton>
      {state.error && <p className="text-[var(--gf-danger)] text-sm">{state.error}</p>}
      {state.ok && state.message && <p className="text-[var(--gf-primary-dark)] text-sm">{state.message}</p>}
    </form>
  );
}

export function DeleteAccountForm() {
  const [state, action] = useActionState(deleteAccountAction, initial);
  return (
    <form action={action} className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <input
          name="confirm"
          className="gf-input max-w-[10rem]"
          placeholder='Type "delete"'
          autoComplete="off"
          spellCheck={false}
          aria-label='Type "delete" to confirm account deletion'
        />
        <SubmitButton variant="danger" className="text-sm!" pendingLabel="Deleting">
          Delete account
        </SubmitButton>
      </div>
      {state.error && <p className="text-[var(--gf-danger)] text-sm">{state.error}</p>}
    </form>
  );
}
