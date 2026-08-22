"use client";

import Link from "next/link";
import { useActionState } from "react";
import { campaignAdminAction, type AdminActionState } from "@/lib/actions/admin";
import { SubmitButton } from "@/components/submit-button";

const initial: AdminActionState = {};

/** One moderation action as its own small form (each carries its own result). */
function ActionForm({
  campaignId,
  action,
  label,
  variant,
}: {
  campaignId: string;
  action: string;
  label: string;
  variant: "primary" | "danger" | "plain";
}) {
  const [state, run] = useActionState(campaignAdminAction, initial);
  return (
    <form action={run} className="inline-flex items-center gap-1">
      <input type="hidden" name="campaignId" value={campaignId} />
      <input type="hidden" name="action" value={action} />
      {action === "SUSPEND" && (
        <input
          name="reason"
          placeholder="reason (shown to owner)"
          autoComplete="off"
          maxLength={500}
          className="gf-input text-xs! py-1! w-48"
        />
      )}
      <SubmitButton variant={variant} className="text-xs! px-2.5! py-1!">
        {label}
      </SubmitButton>
      {state.error && <span className="text-[var(--gf-danger)] text-xs">{state.error}</span>}
      {state.message && <span className="text-[var(--gf-primary-dark)] text-xs">{state.message}</span>}
    </form>
  );
}

/**
 * Staff toolbar shown on the public campaign page to permissioned users. Anyone
 * who can read campaigns gets the link into the operator console; only those who
 * can write campaigns get the moderation buttons.
 */
export function CampaignAdminBar({
  campaignId,
  status,
  featured,
  canModerate,
}: {
  campaignId: string;
  status: string;
  featured: boolean;
  canModerate: boolean;
}) {
  return (
    <div className="gf-card p-3 border border-dashed border-[var(--gf-border)]">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-[0.65rem] font-semibold uppercase tracking-wide text-[var(--gf-faint)]">Staff tools</span>
        <Link href={`/admin/campaigns/${campaignId}`} className="gf-link text-sm">
          Open in operator console
        </Link>
      </div>
      {canModerate && (
        <div className="flex items-center gap-2 flex-wrap mt-2">
          {status === "PENDING_REVIEW" && <ActionForm campaignId={campaignId} action="APPROVE" label="Approve" variant="primary" />}
          {status === "SUSPENDED" ? (
            <ActionForm campaignId={campaignId} action="UNSUSPEND" label="Unsuspend" variant="plain" />
          ) : (
            <ActionForm campaignId={campaignId} action="SUSPEND" label="Suspend" variant="danger" />
          )}
          {featured ? (
            <ActionForm campaignId={campaignId} action="UNFEATURE" label="Unfeature" variant="plain" />
          ) : (
            <ActionForm campaignId={campaignId} action="FEATURE" label="Feature" variant="plain" />
          )}
        </div>
      )}
    </div>
  );
}
