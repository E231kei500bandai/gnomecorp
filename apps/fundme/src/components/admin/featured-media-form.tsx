"use client";

import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";
import { setTopMediaAction, type AdminActionState } from "@/lib/actions/admin";
import { MediaUpload } from "@/components/forms/media-upload";
import { FeaturedMediaTop } from "@/components/featured-media-top";

const initial: AdminActionState = {};

function Save() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className="adm-btn adm-btn-primary">
      {pending ? "Saving" : "Save featured media"}
    </button>
  );
}

export function FeaturedMediaForm({
  initialEnabled,
  initialUrl,
  initialType,
  initialAlt,
  initialLink,
  initialAutoplay,
  initialLoop,
}: {
  initialEnabled: boolean;
  initialUrl: string;
  initialType: string;
  initialAlt: string;
  initialLink: string;
  initialAutoplay: boolean;
  initialLoop: boolean;
}) {
  const [state, action] = useActionState(setTopMediaAction, initial);
  const [enabled, setEnabled] = useState(initialEnabled);
  const [url, setUrl] = useState(initialUrl);
  const [type, setType] = useState(initialType);
  const [alt, setAlt] = useState(initialAlt);
  const [link, setLink] = useState(initialLink);
  const [autoplay, setAutoplay] = useState(initialAutoplay);
  const [loop, setLoop] = useState(initialLoop);

  const isVideo = type.startsWith("video/");

  return (
    <form action={action} className="grid gap-6 md:grid-cols-2">
      <div className="space-y-4">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            name="topMediaEnabled"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="h-4 w-4 accent-[var(--adm-accent)]"
          />
          <span className="text-sm font-semibold">Show featured media at the top of the site</span>
        </label>
        <p className="adm-faint text-xs leading-relaxed">
          Pinned above everything on every public page. Upload an image (PNG/JPG/WebP/GIF, ≤5 MB) or a video
          (MP4/WebM, ≤64 MB). Keep videos short: they load for every visitor, and autoplay is always muted.
        </p>

        <div className="flex flex-col gap-2">
          <MediaUpload onUploaded={(u, t) => { setUrl(u); setType(t); }} />
          {url ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="adm-faint break-all text-xs">{isVideo ? "🎬" : "🖼"} {url}</span>
              <button type="button" className="adm-btn" onClick={() => { setUrl(""); setType(""); }}>
                Remove
              </button>
            </div>
          ) : (
            <span className="adm-faint text-xs">No media uploaded yet.</span>
          )}
        </div>

        {/* Carry the uploaded url + type into the server action. */}
        <input type="hidden" name="topMediaUrl" value={url} />
        <input type="hidden" name="topMediaType" value={type} />

        <label className="flex flex-col gap-1">
          <span className="adm-faint text-[0.58rem] uppercase">Alt text / accessible label</span>
          <input
            name="topMediaAlt"
            value={alt}
            onChange={(e) => setAlt(e.target.value)}
            maxLength={200}
            className="adm-input"
            placeholder="Describe the media"
            autoComplete="off"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="adm-faint text-[0.58rem] uppercase">Click-through link (images only, optional)</span>
          <input
            name="topMediaLink"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            maxLength={500}
            className="adm-input"
            placeholder="/c/some-campaign or https://"
            autoComplete="off"
          />
        </label>

        {isVideo && (
          <div className="flex flex-col gap-2">
            <span className="adm-faint text-[0.58rem] uppercase">Video playback</span>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="topMediaAutoplay" checked={autoplay} onChange={(e) => setAutoplay(e.target.checked)} />
              Autoplay (muted, required by browsers)
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="topMediaLoop" checked={loop} onChange={(e) => setLoop(e.target.checked)} />
              Loop
            </label>
          </div>
        )}

        <div className="flex items-center gap-3 pt-1">
          <Save />
          {state.message && <span className="adm-pos text-xs">{state.message}</span>}
          {state.error && <span className="adm-neg text-xs">{state.error}</span>}
        </div>
      </div>

      <div className="space-y-2">
        <span className="adm-faint text-[0.58rem] uppercase">Live preview</span>
        <div className="overflow-hidden rounded-lg border border-[var(--adm-border)]">
          {url ? (
            <FeaturedMediaTop preview url={url} type={type} alt={alt} link={null} autoplay={autoplay} loop={loop} />
          ) : (
            <div className="adm-faint flex h-40 items-center justify-center text-xs">Upload media to preview it here.</div>
          )}
        </div>
      </div>
    </form>
  );
}
