"use client";

import Link from "next/link";
import { respondInviteAction } from "@/lib/actions/members";
import { SubmitButton } from "@/components/submit-button";
import type { PendingInvitation } from "@/lib/publications";

/** A single pending-invitation card with Accept / Decline (shown in the studio). */
export function InviteResponse({ invitation }: { invitation: PendingInvitation }) {
  return (
    <div className="gf-card p-4 flex items-start justify-between gap-3 flex-wrap">
      <div className="min-w-0">
        <div className="font-semibold">
          {invitation.invitedByName ? `${invitation.invitedByName} invited you` : "You've been invited"} to join{" "}
          <Link href={`/p/${invitation.publicationSlug}`} className="gf-link">
            {invitation.publicationTitle}
          </Link>
        </div>
        <div className="text-sm text-[var(--gf-muted)]">
          as {invitation.role === "CO_OWNER" ? "a co-owner" : "an author"}
          {Number(invitation.revenueSharePct) > 0 ? ` · ${invitation.revenueSharePct}% of revenue` : ""}
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <form action={respondInviteAction}>
          <input type="hidden" name="memberId" value={invitation.memberId} />
          <input type="hidden" name="action" value="ACCEPT" />
          <SubmitButton variant="primary" className="text-sm!">
            Accept
          </SubmitButton>
        </form>
        <form action={respondInviteAction}>
          <input type="hidden" name="memberId" value={invitation.memberId} />
          <input type="hidden" name="action" value="DECLINE" />
          <SubmitButton variant="plain" className="text-sm!">
            Decline
          </SubmitButton>
        </form>
      </div>
    </div>
  );
}
