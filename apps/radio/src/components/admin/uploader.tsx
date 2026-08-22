"use client";

import { useRef, useState } from "react";
import { ActionForm, AdmSubmit, Field, type AdminAction } from "@/components/admin/forms";
import { kindLabel, rotation } from "@/lib/plain";

/**
 * Direct-to-bucket ingest upload.
 *
 * The browser asks the server for a presigned PUT and then sends the bytes straight
 * at the bucket. No audio passes through a route handler, which is the rule that
 * keeps egress free and is far easier to keep than to restore.
 *
 * XMLHttpRequest rather than fetch, because fetch has no upload progress event and a
 * 400 MB WAV with no progress bar reads as a hung page.
 */

export interface PresignResult {
  ok: boolean;
  error?: string;
  key?: string;
  url?: string;
  headers?: Record<string, string>;
}

export function IngestUploader({
  presign,
  register,
  kinds,
  categories,
}: {
  presign: (input: { filename: string; contentType: string; bytes: number }) => Promise<PresignResult>;
  register: AdminAction;
  kinds: string[];
  categories: { code: string; name: string }[];
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [percent, setPercent] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [landed, setLanded] = useState<{ key: string; name: string } | null>(null);

  const upload = async () => {
    const file = input.current?.files?.[0];
    if (!file) return;
    setError(null);
    setBusy(true);
    setPercent(0);
    setLanded(null);

    const signed = await presign({
      filename: file.name,
      contentType: file.type || "application/octet-stream",
      bytes: file.size,
    });
    if (!signed.ok || !signed.url || !signed.key) {
      setBusy(false);
      setError(signed.error ?? "Could not get an upload URL.");
      return;
    }

    try {
      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", signed.url as string);
        for (const [k, v] of Object.entries(signed.headers ?? {})) xhr.setRequestHeader(k, v);
        xhr.upload.onprogress = (e) => e.lengthComputable && setPercent(Math.round((e.loaded / e.total) * 100));
        xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`${xhr.status} ${xhr.statusText}`)));
        xhr.onerror = () => reject(new Error("The upload failed before it reached the bucket."));
        xhr.send(file);
      });
      setLanded({ key: signed.key, name: file.name.replace(/\.[^.]+$/, "") });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="File" hint="Export from the DAW. 600 MB cap. The pipeline reads the format from its bytes, not its name.">
          <input ref={input} type="file" accept="audio/*,.wav,.flac,.aiff,.aif,.m4a,.mp3,.ogg,.opus,.caf" className="adm-input" />
        </Field>
        <button type="button" className="adm-btn adm-btn-primary" onClick={upload} disabled={busy}>
          {busy ? `Uploading ${percent}%` : "Upload"}
        </button>
        {busy && (
          <div className="min-w-40 flex-1">
            <div className="gf-meter">
              <div className="gf-meter-fill" style={{ width: `${percent}%` }} />
            </div>
          </div>
        )}
      </div>

      {error && <span className="adm-neg text-xs">{error}</span>}

      {landed && (
        <ActionForm action={register} className="adm-inset flex flex-wrap items-end gap-3 p-3">
          <input type="hidden" name="sourceKey" value={landed.key} />
          <Field label="Title">
            <input name="title" defaultValue={landed.name} className="adm-input w-64" required />
          </Field>
          <Field label="Credit">
            <input name="onAirCreditName" className="adm-input w-48" />
          </Field>
          {kinds.length === 1 ? (
            <input type="hidden" name="kind" value={kinds[0]} />
          ) : (
            <Field label="What is it">
              <select name="kind" defaultValue={kinds[0]} className="adm-select">
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {kindLabel(k)}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {categories.length > 0 && (
            <Field label="Rotation">
              <select name="category" defaultValue="" className="adm-select">
                <option value="">Decide later</option>
                {categories.map((c) => (
                  <option key={c.code} value={c.code}>
                    {rotation(c.code)?.label ?? c.code}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {!kinds.includes("MUSIC") && (
            <Field label="Pool tag" hint="Bits with the same tag rotate together in a talk slot.">
              <input name="poolTag" className="adm-input w-32" />
            </Field>
          )}
          <AdmSubmit variant="primary" pendingLabel="Adding...">
            Save and process
          </AdmSubmit>
        </ActionForm>
      )}
    </div>
  );
}
