"use client";

import { useActionState, useState } from "react";
import { applyPublisherAction, type PublisherFormState } from "@/lib/actions/publishers";

export function PublisherForm({ mcName }: { mcName: string }) {
  const [state, action, pending] = useActionState<PublisherFormState, FormData>(applyPublisherAction, {});
  const [dest, setDest] = useState<"player" | "firm">("player");

  return (
    <form action={action} className="flex flex-col gap-5">
      {state.error && (
        <p className="gf-inset px-3 py-2 text-sm text-[color:var(--gf-danger)]">{state.error}</p>
      )}

      <Field label="Site name" hint="What your site is called." error={state.fieldErrors?.name}>
        <input name="name" maxLength={80} className="gf-input" placeholder="The Riverside Dispatch" />
      </Field>

      <Field label="Site URL" hint="Where the ads will run. We lock the ad to this site." error={state.fieldErrors?.baseUrl}>
        <input name="baseUrl" className="gf-input" placeholder="https://yoursite.com" />
      </Field>

      <div className="block">
        <div className="gf-label mb-1">Where should payouts go?</div>
        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name="payoutDest" value="player" checked={dest === "player"} onChange={() => setDest("player")} />
            <span>
              My linked account <span className="text-[color:var(--gf-muted)]">({mcName})</span>
            </span>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name="payoutDest" value="firm" checked={dest === "firm"} onChange={() => setDest("firm")} />
            <span>A firm I own</span>
          </label>
          {dest === "firm" && (
            <div>
              <input name="payoutFirm" maxLength={80} className="gf-input" placeholder="Exact firm name" />
              {state.fieldErrors?.payoutFirm && <p className="mt-1 text-[11px] text-[color:var(--gf-danger)]">{state.fieldErrors.payoutFirm}</p>}
              <p className="mt-1 text-[10px] text-[color:var(--gf-muted)]">
                An admin verifies the firm before it can receive payouts.
              </p>
            </div>
          )}
        </div>
      </div>

      <Field label="Anything we should know?" hint="Optional. A line about your site helps our review." error={state.fieldErrors?.contactNote}>
        <textarea name="contactNote" rows={3} maxLength={500} className="gf-input" placeholder="A community news site for DemocracyCraft, about 2k readers a week." />
      </Field>

      <div className="flex items-center gap-3">
        <button disabled={pending} className="gf-btn gf-btn-primary disabled:opacity-40">
          {pending ? "Submitting" : "Submit application"}
        </button>
        <span className="text-xs text-[color:var(--gf-muted)]">We review it before your site can serve ads.</span>
      </div>
    </form>
  );
}

function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <span className="gf-label">{label}</span>
        {hint && !error && <span className="text-[10px] text-[color:var(--gf-muted)]">{hint}</span>}
      </div>
      {children}
      {error && <p className="mt-1 text-[11px] text-[color:var(--gf-danger)]">{error}</p>}
    </label>
  );
}
