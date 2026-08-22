"use client";

import { useActionState } from "react";
import { setReaderWebhookAction, testReaderWebhookAction, type ProfileState } from "@/lib/actions/profile";
import { SubmitButton } from "@/components/submit-button";

const initial: ProfileState = {};

/**
 * The reader's personal Discord delivery. Save and Send-test are separate
 * forms (a test always runs against what's saved) sharing one button row via
 * the `form` attribute, mirroring the creator DistributionForm.
 */
export function ReaderWebhookForm({ webhookUrl }: { webhookUrl: string | null }) {
  const [saveState, saveAction] = useActionState(setReaderWebhookAction, initial);
  const [testState, testAction] = useActionState(testReaderWebhookAction, initial);
  const saveFormId = "reader-webhook-save";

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
        delivery off.
      </p>
      <div className="flex items-center gap-2 flex-wrap pt-1">
        <form id={saveFormId} action={saveAction}>
          <SubmitButton variant="primary" pendingLabel="Saving">
            Save
          </SubmitButton>
        </form>
        {webhookUrl && (
          <form action={testAction}>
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
