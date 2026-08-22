"use client";

import { useActionState } from "react";
import { setDiscordWebhookAction, testDiscordWebhookAction, type PublicationFormState } from "@/lib/actions/publications";
import { SubmitButton } from "@/components/submit-button";

const initial: PublicationFormState = {};

/**
 * Discord delivery settings. Save and Send-test are separate forms (a test
 * always runs against what's saved), but their buttons share one row: the URL
 * input associates with the save form via the `form` attribute so the test
 * form can sit beside it without nesting.
 */
export function DistributionForm({ publicationId, webhookUrl }: { publicationId: string; webhookUrl: string | null }) {
  const [saveState, saveAction] = useActionState(setDiscordWebhookAction, initial);
  const [testState, testAction] = useActionState(testDiscordWebhookAction, initial);
  const saveFormId = `dist-save-${publicationId}`;

  return (
    <div className="space-y-2">
      <label className="block">
        <span className="gf-label">Discord webhook URL</span>
        <input
          form={saveFormId}
          name="webhookUrl"
          type="url"
          defaultValue={webhookUrl ?? ""}
          placeholder="https://discord.com/api/webhooks/"
          className="gf-input w-full"
          autoComplete="off"
        />
      </label>
      <p className="text-xs text-[var(--gf-faint)]">
        In your Discord channel: Settings → Integrations → Webhooks → New Webhook → Copy URL. Leave empty to turn
        announcements off.
      </p>
      <div className="flex items-center gap-2 flex-wrap pt-1">
        <form id={saveFormId} action={saveAction}>
          <input type="hidden" name="publicationId" value={publicationId} />
          <SubmitButton variant="primary" pendingLabel="Saving">
            Save
          </SubmitButton>
        </form>
        {webhookUrl && (
          <form action={testAction}>
            <input type="hidden" name="publicationId" value={publicationId} />
            <SubmitButton variant="plain" pendingLabel="Sending">
              Send test
            </SubmitButton>
          </form>
        )}
        {saveState.error && <span className="text-[var(--gf-danger)] text-sm">{saveState.error}</span>}
        {saveState.ok && saveState.message && <span className="text-[var(--gf-primary-dark)] text-sm">{saveState.message}</span>}
        {testState.error && <span className="text-[var(--gf-danger)] text-sm">{testState.error}</span>}
        {testState.ok && testState.message && <span className="text-[var(--gf-primary-dark)] text-sm">{testState.message}</span>}
      </div>
    </div>
  );
}
