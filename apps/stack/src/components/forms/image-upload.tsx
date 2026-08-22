"use client";

import { useRef, useState } from "react";

/** Upload an image to our own storage; calls onUploaded with the durable /uploads/<name> URL. */
export function ImageUpload({ onUploaded, label = "⬆ Upload an image" }: { onUploaded: (url: string) => void; label?: string }) {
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
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok) setError(data.error ?? "Upload failed.");
      else if (data.url) onUploaded(data.url);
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
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="hidden"
        onChange={onPick}
      />
      <button type="button" onClick={() => inputRef.current?.click()} disabled={busy} className="gf-btn gf-btn-ghost text-sm">
        {busy ? "Uploading" : label}
      </button>
      {error && <span className="text-xs text-[var(--gf-danger)]">{error}</span>}
    </div>
  );
}
