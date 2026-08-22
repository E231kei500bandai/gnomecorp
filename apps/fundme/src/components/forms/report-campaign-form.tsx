"use client";

import { useActionState, useState } from "react";
import { createReportAction, type ReportState } from "@/lib/actions/reports";
import { SubmitButton } from "@/components/submit-button";

const initial: ReportState = {};

/** A low-key "Report this campaign" control that expands to a reason box. */
export function ReportCampaignForm({ campaignId }: { campaignId: string }) {
  const [open, setOpen] = useState(false);
  const [state, action] = useActionState(createReportAction, initial);

  if (state.ok) {
    return <p className="text-xs text-[var(--gf-muted)]">{state.message}</p>;
  }
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-xs text-[var(--gf-faint)] underline hover:text-[var(--gf-danger)]"
      >
        Report this campaign
      </button>
    );
  }
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="targetType" value="CAMPAIGN" />
      <input type="hidden" name="targetId" value={campaignId} />
      <textarea
        name="reason"
        required
        minLength={10}
        maxLength={1000}
        rows={3}
        placeholder="What's wrong with this campaign? (at least 10 characters)"
        className="gf-input w-full text-sm"
      />
      <div className="flex items-center gap-2">
        <SubmitButton variant="danger" pendingLabel="Sending...">
          Submit report
        </SubmitButton>
        <button type="button" onClick={() => setOpen(false)} className="text-xs text-[var(--gf-faint)]">
          Cancel
        </button>
      </div>
      {state.error && <p className="text-sm text-[var(--gf-danger)]">{state.error}</p>}
    </form>
  );
}
