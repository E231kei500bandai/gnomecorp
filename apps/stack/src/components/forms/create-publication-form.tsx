"use client";

import { useActionState, useState } from "react";
import { createPublicationAction, type PublicationFormState } from "@/lib/actions/publications";
import { PUBLICATION_CATEGORIES } from "@/lib/validation";
import { SubmitButton } from "@/components/submit-button";
import { CoverImagePositioner } from "@/components/forms/cover-image-positioner";
import { LogoPreview } from "@/components/forms/logo-preview";
import { ImageUpload } from "@/components/forms/image-upload";
import { Field } from "@/components/forms/field";
import { DEFAULT_COVER_POS, serializeCoverPos, type CoverPos } from "@/lib/cover";

const initial: PublicationFormState = {};

export function CreatePublicationForm() {
  const [state, action] = useActionState(createPublicationAction, initial);
  const [cover, setCover] = useState("");
  const [coverPos, setCoverPos] = useState<CoverPos>(DEFAULT_COVER_POS);
  const [logo, setLogo] = useState("");
  const showPositioner = /^(https?:\/\/|\/uploads\/)/.test(cover);

  return (
    <form action={action} className="space-y-5">
      <Field label="Publication name" hint="What readers will know you by.">
        <input name="title" required minLength={3} maxLength={120} className="gf-input" placeholder="The Riverside Dispatch" />
      </Field>

      <Field label="One-line description" hint="Shown on cards, the directory, and link previews.">
        <input name="description" required maxLength={280} className="gf-input" placeholder="Independent reporting on DemocracyCraft politics." />
      </Field>

      <Field label="Category">
        <select name="category" className="gf-input" defaultValue="News">
          {PUBLICATION_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </Field>

      <Field label="About" hint="Tell readers what this publication covers and what to expect.">
        <textarea
          name="about"
          required
          rows={8}
          maxLength={20000}
          className="gf-input"
          placeholder="Who you are, what you write about, and how often readers can expect new posts"
        />
      </Field>

      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="Logo (optional)" hint="A small square image for your masthead. Upload one, or paste a permanent link.">
          <input
            name="logoUrl"
            type="text"
            value={logo}
            onChange={(e) => setLogo(e.target.value)}
            className="gf-input"
            placeholder="Upload below, or paste a https:// link"
            autoComplete="off"
          />
          <div className="mt-2">
            <ImageUpload label="⬆ Upload logo" onUploaded={setLogo} />
          </div>
          {/^(https?:\/\/|\/uploads\/)/.test(logo) && <LogoPreview url={logo} />}
        </Field>
        <Field label="Cover image (optional)" hint="Upload an image (recommended, it stays forever), or paste a permanent link. Avoid Discord links; they expire.">
          <input
            name="coverImageUrl"
            type="text"
            className="gf-input"
            placeholder="Upload below, or paste a https:// link"
            value={cover}
            onChange={(e) => {
              setCover(e.target.value);
              setCoverPos(DEFAULT_COVER_POS); // a new image needs fresh framing
            }}
          />
          <div className="mt-2">
            <ImageUpload
              label="⬆ Upload cover"
              onUploaded={(url) => {
                setCover(url);
                setCoverPos(DEFAULT_COVER_POS);
              }}
            />
          </div>
        </Field>
      </div>

      {showPositioner && <CoverImagePositioner url={cover} value={coverPos} onChange={setCoverPos} />}
      <input type="hidden" name="coverPos" value={showPositioner ? (serializeCoverPos(coverPos) ?? "") : ""} />


      <SubmitButton variant="primary" className="w-full!" pendingLabel="Creating">
        Create publication
      </SubmitButton>
      {state.error && <p className="text-[var(--gf-danger)] text-sm">{state.error}</p>}
    </form>
  );
}
