"use client";

import { useActionState, useState, type ReactNode } from "react";
import Link from "next/link";
import { editCampaignAction, type CampaignFormState } from "@/lib/actions/campaigns";
import { CAMPAIGN_CATEGORIES } from "@/lib/validation";
import { SubmitButton } from "@/components/submit-button";
import { MarkdownEditor } from "@/components/forms/markdown-editor";
import { CoverImagePositioner } from "@/components/forms/cover-image-positioner";
import { ImageUpload } from "@/components/forms/image-upload";
import { DEFAULT_COVER_POS, serializeCoverPos, type CoverPos } from "@/lib/cover";
import type { CampaignEditData } from "@/lib/campaigns";

const initial: CampaignFormState = {};

export function EditCampaignForm({ campaign }: { campaign: CampaignEditData }) {
  const [state, action] = useActionState(editCampaignAction, initial);
  const [cover, setCover] = useState(campaign.coverImageUrl ?? "");
  const [coverPos, setCoverPos] = useState<CoverPos>(campaign.coverPos);
  const showPositioner = /^(https?:\/\/|\/uploads\/)/.test(cover);

  return (
    <form action={action} className="space-y-5">
      <input type="hidden" name="campaignId" value={campaign.id} />

      <Field label="Campaign title" hint="A clear, specific title backers will recognise.">
        <input name="title" required minLength={4} maxLength={120} defaultValue={state.values?.title ?? campaign.title} className="gf-input" />
      </Field>

      <Field label="One-line summary" hint="Shown on cards and link previews.">
        <input name="summary" required maxLength={280} defaultValue={state.values?.summary ?? campaign.summary} className="gf-input" />
      </Field>

      <Field label="Category">
        <select name="category" className="gf-input" defaultValue={state.values?.category ?? campaign.category}>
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
          initialValue={state.values?.story ?? campaign.story}
          rows={12}
          maxLength={20000}
          required
        />
      </Field>

      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="Goal amount (optional)" hint="Leave blank for an open-ended campaign.">
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--gf-muted)]">$</span>
            <input
              name="goalAmount"
              inputMode="decimal"
              maxLength={25}
              defaultValue={state.values?.goalAmount ?? campaign.goalAmount ?? ""}
              className="gf-input pl-8!"
              placeholder="10000.00"
              autoComplete="off"
            />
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
              const v = e.target.value;
              setCover(v);
              // Keep the saved framing if the image is unchanged; reset it for a new image.
              setCoverPos(v === (campaign.coverImageUrl ?? "") ? campaign.coverPos : DEFAULT_COVER_POS);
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

      {showPositioner && <CoverImagePositioner url={cover} value={coverPos} onChange={setCoverPos} />}
      <input type="hidden" name="coverPos" value={showPositioner ? serializeCoverPos(coverPos) ?? "" : ""} />

      <Field label="End date (optional)" hint="Contributions stop after this date. Leave blank for no deadline.">
        <input name="deadline" type="date" defaultValue={state.values?.deadline ?? campaign.deadline ?? ""} className="gf-input" />
      </Field>

      <div className="gf-inset p-3 text-sm text-[var(--gf-muted)]">
        Who funds pay out to is set at launch and can&apos;t be changed here, so backers always know where their
        contributions go.
      </div>

      <div className="flex items-center gap-4 flex-wrap">
        <SubmitButton variant="primary" pendingLabel="Saving...">
          Save changes
        </SubmitButton>
        <Link href={`/c/${campaign.slug}`} className="gf-link text-sm">
          View campaign →
        </Link>
      </div>
      {state.error && <p className="text-[var(--gf-danger)] text-sm">{state.error}</p>}
      {state.ok && state.message && <p className="text-[var(--gf-primary-dark)] text-sm font-medium">{state.message}</p>}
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
