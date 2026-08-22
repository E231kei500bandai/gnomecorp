"use client";

import { useActionState, useState, type ReactNode } from "react";
import { createCampaignAction, type CampaignFormState } from "@/lib/actions/campaigns";
import { CAMPAIGN_CATEGORIES } from "@/lib/validation";
import { SubmitButton } from "@/components/submit-button";
import { MarkdownEditor } from "@/components/forms/markdown-editor";
import { CoverImagePositioner } from "@/components/forms/cover-image-positioner";
import { ImageUpload } from "@/components/forms/image-upload";
import { DEFAULT_COVER_POS, serializeCoverPos, type CoverPos } from "@/lib/cover";

const initial: CampaignFormState = {};

export function CreateCampaignForm() {
  const [state, action] = useActionState(createCampaignAction, initial);
  const [beneficiary, setBeneficiary] = useState("SELF");
  const [cover, setCover] = useState("");
  const [coverPos, setCoverPos] = useState<CoverPos>(DEFAULT_COVER_POS);
  const showPositioner = /^(https?:\/\/|\/uploads\/)/.test(cover);

  return (
    <form action={action} className="space-y-5">
      <Field label="Campaign title" hint="A clear, specific title backers will recognise.">
        <input name="title" required maxLength={120} defaultValue={state.values?.title ?? ""} className="gf-input" placeholder="Help rebuild the Riverside Market" />
      </Field>

      <Field label="One-line summary" hint="Shown on cards and link previews.">
        <input name="summary" required maxLength={280} defaultValue={state.values?.summary ?? ""} className="gf-input" placeholder="Restoring the market after the great flood." />
      </Field>

      <Field label="Category">
        <select name="category" className="gf-input" defaultValue={state.values?.category ?? "Community"}>
          {CAMPAIGN_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </Field>

      <Field label="Your story" hint="What you're raising money for and how the funds will be used.">
        <MarkdownEditor
          name="story"
          initialValue={state.values?.story ?? ""}
          rows={12}
          maxLength={20000}
          required
          placeholder="Explain what you're raising money for and how you'll use the funds."
        />
      </Field>

      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="Goal amount (optional)" hint="Leave blank for an open-ended campaign.">
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--gf-muted)]">$</span>
            <input name="goalAmount" inputMode="decimal" maxLength={25} defaultValue={state.values?.goalAmount ?? ""} className="gf-input pl-8!" placeholder="10000.00" autoComplete="off" />
          </div>
        </Field>
        <Field label="Cover image (optional)" hint="Upload an image (recommended, it stays forever), or paste a permanent direct link. Avoid Discord links; they expire after a day.">
          <input
            name="coverImageUrl"
            type="text"
            className="gf-input"
            placeholder="Upload below, or paste https://..."
            value={cover}
            onChange={(e) => {
              setCover(e.target.value);
              setCoverPos(DEFAULT_COVER_POS); // a new image needs fresh framing
            }}
          />
          <div className="mt-2">
            <ImageUpload
              onUploaded={(url) => {
                setCover(url);
                setCoverPos(DEFAULT_COVER_POS);
              }}
            />
          </div>
        </Field>
      </div>

      {showPositioner && (
        <CoverImagePositioner url={cover} value={coverPos} onChange={setCoverPos} />
      )}
      <input type="hidden" name="coverPos" value={showPositioner ? serializeCoverPos(coverPos) ?? "" : ""} />

      <Field label="End date (optional)" hint="Contributions stop after this date. Leave blank for no deadline.">
        <input name="deadline" type="date" defaultValue={state.values?.deadline ?? ""} className="gf-input" />
      </Field>

      <Field label="Who are you raising for?">
        <div className="space-y-2 text-sm">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="radio"
              name="beneficiaryType"
              value="SELF"
              checked={beneficiary === "SELF"}
              onChange={() => setBeneficiary("SELF")}
            />
            Myself, paid out to my linked Minecraft account
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="radio"
              name="beneficiaryType"
              value="OTHER"
              checked={beneficiary === "OTHER"}
              onChange={() => setBeneficiary("OTHER")}
            />
            Someone else
          </label>
          {beneficiary === "OTHER" && (
            <input name="beneficiaryName" defaultValue={state.values?.beneficiaryName ?? ""} className="gf-input" placeholder="Their Minecraft name" autoComplete="off" />
          )}
        </div>
      </Field>

      <div className="gf-inset p-3 text-sm text-[var(--gf-muted)]">
        GnomeFundMe charges no platform fee. Campaigns keep 100% of every contribution, and you can withdraw raised
        funds to the payout account at any time. There are no payout fees.
      </div>

      <SubmitButton variant="primary" className="w-full!" pendingLabel="Launching...">
        Launch campaign
      </SubmitButton>
      {state.error && <p className="text-[var(--gf-danger)] text-sm">{state.error}</p>}
    </form>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <label className="gf-label">{label}</label>
      {children}
      {hint && <p className="text-xs text-[var(--gf-faint)] mt-1">{hint}</p>}
    </div>
  );
}
