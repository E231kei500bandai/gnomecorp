import { campaignStatusAction } from "@/lib/actions/campaigns";
import { SubmitButton } from "@/components/submit-button";

/** Owner pause / resume / close buttons (server component; each is a tiny form). */
export function CampaignOwnerControls({ campaignId, status }: { campaignId: string; status: string }) {
  return (
    <div className="flex flex-wrap gap-2">
      {status === "ACTIVE" && <StatusButton campaignId={campaignId} action="PAUSE" label="Pause" variant="plain" />}
      {status === "PAUSED" && <StatusButton campaignId={campaignId} action="RESUME" label="Resume" variant="primary" />}
      {(status === "ACTIVE" || status === "PAUSED") && (
        <StatusButton campaignId={campaignId} action="CLOSE" label="Close campaign" variant="danger" />
      )}
    </div>
  );
}

function StatusButton({
  campaignId,
  action,
  label,
  variant,
}: {
  campaignId: string;
  action: string;
  label: string;
  variant: "primary" | "danger" | "gold" | "plain";
}) {
  return (
    <form action={campaignStatusAction}>
      <input type="hidden" name="campaignId" value={campaignId} />
      <input type="hidden" name="action" value={action} />
      <SubmitButton variant={variant}>{label}</SubmitButton>
    </form>
  );
}
