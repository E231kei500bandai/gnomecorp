"use client";

import { useActionState } from "react";
import { addRewardTierAction, deleteRewardTierAction, type CampaignFormState } from "@/lib/actions/campaigns";
import { SubmitButton } from "@/components/submit-button";

const initial: CampaignFormState = {};

export function AddRewardTierForm({ campaignId }: { campaignId: string }) {
  const [state, action] = useActionState(addRewardTierAction, initial);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="campaignId" value={campaignId} />
      <div className="grid sm:grid-cols-2 gap-2">
        <input name="title" required maxLength={120} placeholder="Reward title" className="gf-input" autoComplete="off" />
        <input name="minAmount" inputMode="decimal" required placeholder="Min amount ($)" className="gf-input" autoComplete="off" />
      </div>
      <textarea name="description" required rows={2} maxLength={2000} placeholder="What backers get at this tier" className="gf-input" />
      <div className="flex items-center gap-2 flex-wrap">
        <input name="limit" inputMode="numeric" placeholder="Limit (optional)" className="gf-input max-w-[12rem]" autoComplete="off" />
        <SubmitButton variant="primary" pendingLabel="Adding...">
          Add reward
        </SubmitButton>
      </div>
      {state.error && <p className="text-[var(--gf-danger)] text-sm">{state.error}</p>}
      {state.ok && state.message && <p className="text-[var(--gf-primary-dark)] text-sm">{state.message}</p>}
    </form>
  );
}

export function DeleteRewardTierButton({ tierId }: { tierId: string }) {
  return (
    <form action={deleteRewardTierAction}>
      <input type="hidden" name="tierId" value={tierId} />
      <SubmitButton variant="plain" className="text-xs! px-2! py-1!">
        Remove
      </SubmitButton>
    </form>
  );
}
