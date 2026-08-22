"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { editPublicationAction, type PublicationFormState } from "@/lib/actions/publications";
import { PUBLICATION_CATEGORIES } from "@/lib/validation";
import { SubmitButton } from "@/components/submit-button";
import { CoverImagePositioner } from "@/components/forms/cover-image-positioner";
import { LogoPreview } from "@/components/forms/logo-preview";
import { ImageUpload } from "@/components/forms/image-upload";
import { Field } from "@/components/forms/field";
import { DEFAULT_COVER_POS, serializeCoverPos, type CoverPos } from "@/lib/cover";
import type { PublicationEditData } from "@/lib/publications";

const initial: PublicationFormState = {};

export function EditPublicationForm({ publication }: { publication: PublicationEditData }) {
  const [state, action] = useActionState(editPublicationAction, initial);
  const [cover, setCover] = useState(publication.coverImageUrl ?? "");
  const [coverPos, setCoverPos] = useState<CoverPos>(publication.coverPos);
  const [logo, setLogo] = useState(publication.logoUrl ?? "");
  const showPositioner = /^(https?:\/\/|\/uploads\/)/.test(cover);

  return (
    <form action={action} className="space-y-5">
      <input type="hidden" name="publicationId" value={publication.id} />

      <Field label="Publication name">
        <input name="title" required minLength={3} maxLength={120} defaultValue={publication.title} className="gf-input" />
      </Field>

      <Field label="One-line description" hint="Shown on cards, the directory, and link previews.">
        <input name="description" required maxLength={280} defaultValue={publication.description} className="gf-input" />
      </Field>

      <Field label="Category">
        <select name="category" className="gf-input" defaultValue={publication.category}>
          {PUBLICATION_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </Field>

      <Field label="About" hint="Tell readers what this publication covers and what to expect.">
        <textarea name="about" required rows={8} maxLength={20000} defaultValue={publication.about} className="gf-input" />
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
              const v = e.target.value;
              setCover(v);
              // Keep the saved framing if the image is unchanged; reset it for a new image.
              setCoverPos(v === (publication.coverImageUrl ?? "") ? publication.coverPos : DEFAULT_COVER_POS);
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

      <div className="flex items-center gap-4 flex-wrap">
        <SubmitButton variant="primary" pendingLabel="Saving">
          Save changes
        </SubmitButton>
        <Link href={`/p/${publication.slug}`} className="gf-link text-sm">
          View publication →
        </Link>
      </div>
      {state.error && <p className="text-[var(--gf-danger)] text-sm">{state.error}</p>}
      {state.ok && state.message && <p className="text-[var(--gf-primary-dark)] text-sm font-medium">{state.message}</p>}
    </form>
  );
}
