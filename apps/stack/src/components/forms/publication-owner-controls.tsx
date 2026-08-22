import { publicationStatusAction } from "@/lib/actions/publications";
import { SubmitButton } from "@/components/submit-button";

/**
 * Owner pause / resume / archive / unarchive buttons (server component; each is a
 * tiny form). Moderation states (PENDING_REVIEW / SUSPENDED) show no controls -
 * the action refuses to override them anyway.
 *
 * Billing follows the status: PAUSED freezes subscriber renewals until resume;
 * ARCHIVED stops them for good (subscribers keep what they paid for, then their
 * subscriptions expire unbilled). The confirms spell that out.
 */
export function PublicationOwnerControls({ publicationId, status }: { publicationId: string; status: string }) {
  return (
    <div className="flex flex-wrap gap-2">
      {status === "ACTIVE" && (
        <StatusButton
          publicationId={publicationId}
          action="PAUSE"
          label="Pause"
          variant="plain"
          confirm="Pause this publication? New purchases stop and subscriber billing freezes until you resume. Readers keep access."
        />
      )}
      {(status === "PAUSED" || status === "ARCHIVED") && (
        <StatusButton
          publicationId={publicationId}
          action="RESUME"
          label={status === "ARCHIVED" ? "Unarchive" : "Resume"}
          variant="primary"
        />
      )}
      {(status === "ACTIVE" || status === "PAUSED") && (
        <StatusButton
          publicationId={publicationId}
          action="ARCHIVE"
          label="Archive"
          variant="danger"
          confirm="Archive this publication? It leaves discovery, new purchases stop, and subscribers are never billed again (they keep access until their paid period ends). You can unarchive later."
        />
      )}
    </div>
  );
}

function StatusButton({
  publicationId,
  action,
  label,
  variant,
  confirm,
}: {
  publicationId: string;
  action: string;
  label: string;
  variant: "primary" | "danger" | "gold" | "plain";
  confirm?: string;
}) {
  return (
    <form action={publicationStatusAction}>
      <input type="hidden" name="publicationId" value={publicationId} />
      <input type="hidden" name="action" value={action} />
      <SubmitButton variant={variant} confirm={confirm}>
        {label}
      </SubmitButton>
    </form>
  );
}
