"use client";

import { useRef, useState } from "react";

/**
 * Admin uploader for the featured-media banner: an image OR a video. Posts to
 * /api/upload (video is admin-gated there) and calls onUploaded with the durable
 * /uploads/<name> URL and the file's MIME type.
 */
export function MediaUpload({
  onUploaded,
  label = "⬆ Upload image or video",
}: {
  onUploaded: (url: string, type: string) => void;
  label?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/upload", { method: "POST", body: fd });
      const data = (await res.json().catch(() => ({}))) as { url?: string; type?: string; error?: string };
      if (!res.ok) setError(data.error ?? "Upload failed.");
      else if (data.url) onUploaded(data.url, data.type ?? file.type);
    } catch {
      setError("Upload failed. Try again.");
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <div className="flex items-center gap-3">
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime"
        className="hidden"
        onChange={onPick}
      />
      <button type="button" onClick={() => inputRef.current?.click()} disabled={busy} className="adm-btn">
        {busy ? "Uploading" : label}
      </button>
      {error && <span className="adm-neg text-xs">{error}</span>}
    </div>
  );
}
