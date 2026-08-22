"use client";

import { useRef, useState, type ReactNode } from "react";
import { clsx } from "clsx";
import { renderMarkdown } from "@/lib/markdown";

// GFM's /api/upload accepts images only (see src/app/api/upload/route.ts).
const IMAGE_ACCEPT = "image/png,image/jpeg,image/webp,image/gif";
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

interface MarkdownEditorProps {
  /** Form field name the body submits under (e.g. "story", "body"). */
  name: string;
  /** Seed value for edits / re-populated forms. */
  initialValue?: string;
  rows?: number;
  maxLength?: number;
  required?: boolean;
  placeholder?: string;
  /** Show the "Insert image" button + drag/drop/paste upload (default on). */
  allowImages?: boolean;
}

/**
 * A plain-Markdown editor with a formatting toolbar, live preview, and inline
 * image upload. The submitted value stays raw Markdown; it's rendered safely
 * through renderMarkdown() at display time (and here in the preview).
 */
export function MarkdownEditor({
  name,
  initialValue = "",
  rows = 12,
  maxLength,
  required = false,
  placeholder,
  allowImages = true,
}: MarkdownEditorProps) {
  const [body, setBody] = useState(initialValue);
  const [showPreview, setShowPreview] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Splice text at the caret (or append if the textarea isn't focused). Functional
  // setState so concurrent uploads never clobber the body.
  function insertAtCursor(snippet: string) {
    const ta = textareaRef.current;
    const start = ta?.selectionStart ?? null;
    const end = ta?.selectionEnd ?? null;
    setBody((prev) =>
      start == null || end == null || start > prev.length ? prev + snippet : prev.slice(0, start) + snippet + prev.slice(end),
    );
    if (ta && start != null) {
      requestAnimationFrame(() => {
        ta.focus();
        ta.setSelectionRange(start + snippet.length, start + snippet.length);
      });
    }
  }

  /** Wrap the selection (or a placeholder) in a Markdown marker, keeping it selected. */
  function wrapSelection(marker: string, placeholderText = "text") {
    const ta = textareaRef.current;
    if (!ta) {
      insertAtCursor(`${marker}${placeholderText}${marker}`);
      return;
    }
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const selectedLen = end > start ? end - start : placeholderText.length;
    // Functional update so a concurrent upload's insert isn't clobbered by a stale closure.
    setBody((prev) => {
      const selected = prev.slice(start, end) || placeholderText;
      return prev.slice(0, start) + marker + selected + marker + prev.slice(end);
    });
    const selStart = start + marker.length;
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(selStart, selStart + selectedLen);
    });
  }

  /** Prefix the current line (heading, list marker, and the like). */
  function linePrefix(prefix: string) {
    const ta = textareaRef.current;
    const pos = ta?.selectionStart ?? body.length;
    setBody((prev) => {
      const p = Math.min(pos, prev.length);
      const lineStart = prev.lastIndexOf("\n", Math.max(0, p - 1)) + 1;
      return prev.slice(0, lineStart) + prefix + prev.slice(lineStart);
    });
    requestAnimationFrame(() => {
      ta?.focus();
      ta?.setSelectionRange(pos + prefix.length, pos + prefix.length);
    });
  }

  /** Turn the selection into a link, leaving the URL placeholder selected. */
  function insertLink() {
    const ta = textareaRef.current;
    if (!ta) {
      insertAtCursor("[text](https://)");
      return;
    }
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const selectedLen = end > start ? end - start : 4; // "text"
    setBody((prev) => {
      const selected = prev.slice(start, end) || "text";
      return prev.slice(0, start) + `[${selected}](https://)` + prev.slice(end);
    });
    const urlStart = start + selectedLen + 3; // past "[selected]("
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(urlStart, urlStart + 8);
    });
  }

  // Upload one image via /api/upload and insert its Markdown at the cursor.
  async function uploadOne(file: File) {
    setUploading((n) => n + 1);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/upload", { method: "POST", body: fd });
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !data.url) setUploadError(data.error ?? "Upload failed.");
      else {
        const snippet = `\n![](${data.url})\n`;
        // The textarea's maxLength caps typing but not programmatic inserts; guard
        // here so an upload can't silently push the body over the server's cap.
        if (maxLength != null && body.length + snippet.length > maxLength) {
          setUploadError("You're at the character limit. Remove some text before adding an image.");
        } else {
          insertAtCursor(snippet);
          setUploadError(null);
        }
      }
    } catch {
      setUploadError("Upload failed. Try again.");
    } finally {
      setUploading((n) => n - 1);
    }
  }

  function addFiles(files: FileList | File[]) {
    if (!allowImages) return;
    for (const file of Array.from(files).filter((f) => f.size > 0)) {
      if (!IMAGE_TYPES.has(file.type)) {
        setUploadError("Use a PNG, JPG, WebP, or GIF image.");
        continue;
      }
      if (file.size > IMAGE_MAX_BYTES) {
        setUploadError("Each image must be under 5 MB.");
        continue;
      }
      setUploadError(null);
      void uploadOne(file);
    }
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        {!showPreview ? (
          <div className="flex items-center gap-1 flex-wrap">
            <ToolbarButton title="Bold" onClick={() => wrapSelection("**")}>
              <span className="font-bold">B</span>
            </ToolbarButton>
            <ToolbarButton title="Italic" onClick={() => wrapSelection("*")}>
              <span className="italic">I</span>
            </ToolbarButton>
            <ToolbarButton title="Heading" onClick={() => linePrefix("## ")}>
              H2
            </ToolbarButton>
            <ToolbarButton title="List item" onClick={() => linePrefix("- ")}>
              • List
            </ToolbarButton>
            <ToolbarButton title="Insert a link" onClick={insertLink}>
              Link
            </ToolbarButton>
            <a
              href="https://www.markdownguide.org/basic-syntax/"
              target="_blank"
              rel="noopener noreferrer"
              className="ml-1 text-xs gf-link"
            >
              Markdown help ↗
            </a>
          </div>
        ) : (
          <span className="text-xs text-[var(--gf-faint)]">Preview</span>
        )}
        <button type="button" onClick={() => setShowPreview((v) => !v)} className="text-xs gf-link shrink-0">
          {showPreview ? "Edit" : "Preview"}
        </button>
      </div>

      {showPreview ? (
        <>
          <div
            className="gf-card p-4 min-h-[8rem] prose"
            dangerouslySetInnerHTML={{
              __html: body.trim() ? renderMarkdown(body) : "<p class='text-[var(--gf-faint)]'>Nothing to preview yet.</p>",
            }}
          />
          <input type="hidden" name={name} value={body} />
        </>
      ) : (
        <div
          onDrop={
            allowImages
              ? (e) => {
                  e.preventDefault();
                  setDragOver(false);
                  if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
                }
              : undefined
          }
          onDragOver={
            allowImages
              ? (e) => {
                  e.preventDefault();
                  setDragOver(true);
                }
              : undefined
          }
          onDragLeave={allowImages ? () => setDragOver(false) : undefined}
          className={clsx("relative rounded-md", dragOver && "ring-2 ring-[var(--gf-primary)]")}
        >
          <textarea
            ref={textareaRef}
            name={name}
            required={required}
            rows={rows}
            maxLength={maxLength}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onPaste={
              allowImages
                ? (e) => {
                    const files = Array.from(e.clipboardData?.files ?? []);
                    if (files.length) {
                      e.preventDefault();
                      addFiles(files);
                    }
                  }
                : undefined
            }
            className="gf-input font-mono text-sm!"
            placeholder={placeholder}
          />
          {dragOver && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-md bg-[var(--gf-surface)]/85 text-sm font-semibold text-[var(--gf-primary)]">
              Drop image
            </div>
          )}
        </div>
      )}

      {allowImages && !showPreview && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept={IMAGE_ACCEPT}
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="Upload an image and insert it at the cursor"
            className="inline-flex items-center gap-1 rounded-md border border-[var(--gf-border)] px-2 py-1 text-xs font-medium text-[var(--gf-muted)] transition-colors hover:text-[var(--gf-text)]"
          >
            🖼 Insert image
          </button>
          {uploading > 0 && <span className="text-xs text-[var(--gf-faint)]">Uploading</span>}
          {uploadError && <span className="text-xs text-[var(--gf-danger)]">{uploadError}</span>}
          <span className="ml-auto text-xs text-[var(--gf-faint)]">Or drop or paste an image, up to 5 MB</span>
          {maxLength != null && (
            <span className={clsx("text-xs tabular-nums", body.length > maxLength ? "text-[var(--gf-danger)]" : "text-[var(--gf-faint)]")}>
              {body.length.toLocaleString()}/{maxLength.toLocaleString()}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function ToolbarButton({ title, onClick, children }: { title: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className="inline-flex items-center justify-center min-w-7 rounded-md border border-[var(--gf-border)] px-1.5 py-0.5 text-xs font-medium text-[var(--gf-muted)] transition-colors hover:text-[var(--gf-text)] hover:border-[var(--gf-primary)]"
    >
      {children}
    </button>
  );
}
