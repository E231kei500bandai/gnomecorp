"use client";

import { useActionState } from "react";
import { createApiKeyAction, revokeApiKeyAction, type ApiKeyFormState } from "@/lib/actions/api-keys";
import { SubmitButton } from "@/components/submit-button";

const initial: ApiKeyFormState = {};

export function CreateApiKeyForm({ campaignId }: { campaignId: string }) {
  const [state, action] = useActionState(createApiKeyAction, initial);
  return (
    <div className="space-y-2">
      <form action={action} className="flex items-center gap-2 flex-wrap">
        <input type="hidden" name="campaignId" value={campaignId} />
        <input
          name="label"
          maxLength={60}
          placeholder="Label (optional)"
          className="gf-input max-w-[16rem]"
          autoComplete="off"
        />
        <SubmitButton variant="primary" pendingLabel="Creating...">
          Create key
        </SubmitButton>
      </form>
      {state.error && <p className="text-[var(--gf-danger)] text-sm">{state.error}</p>}
      {state.ok && state.plaintext && (
        <div className="gf-inset p-3 space-y-1">
          <div className="gf-label">{state.tokenId} (shown once)</div>
          <input
            readOnly
            value={state.plaintext}
            className="gf-input font-mono text-xs w-full"
            onFocus={(e) => e.currentTarget.select()}
            aria-label="API key"
          />
        </div>
      )}
    </div>
  );
}

export function RevokeApiKeyButton({ keyId }: { keyId: string }) {
  return (
    <form action={revokeApiKeyAction}>
      <input type="hidden" name="keyId" value={keyId} />
      <SubmitButton variant="plain" className="text-xs! px-2! py-1!">
        Revoke
      </SubmitButton>
    </form>
  );
}
