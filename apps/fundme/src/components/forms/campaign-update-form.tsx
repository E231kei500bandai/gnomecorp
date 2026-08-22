"use client";

import { useActionState } from "react";
import { postUpdateAction, type CampaignFormState } from "@/lib/actions/campaigns";
import { SubmitButton } from "@/components/submit-button";
import { MarkdownEditor } from "@/components/forms/markdown-editor";

const initial: CampaignFormState = {};

export function CampaignUpdateForm({ campaignId }: { campaignId: string }) {
  const [state, action] = useActionState(postUpdateAction, initial);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="campaignId" value={campaignId} />
      <input name="title" maxLength={120} placeholder="Update title (optional)" className="gf-input" />
      <MarkdownEditor
        name="body"
        rows={5}
        maxLength={5000}
        required
        placeholder="Share progress with your backers."
      />
      <SubmitButton variant="primary" pendingLabel="Posting...">
        Post update
      </SubmitButton>
      {state.error && <p className="text-[var(--gf-danger)] text-sm">{state.error}</p>}
      {state.ok && state.message && <p className="text-[var(--gf-primary-dark)] text-sm">{state.message}</p>}
    </form>
  );
}
