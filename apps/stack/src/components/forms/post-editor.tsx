"use client";

import { useActionState, useRef, useState, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { clsx } from "clsx";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createPostAction, editPostAction, type PostFormState } from "@/lib/actions/posts";
import { renderMarkdown } from "@/lib/markdown";
import { POST_MEDIA_ACCEPT, POST_MEDIA_MAX_BYTES, isCommentMediaType } from "@/lib/media";
import { CoverImagePositioner } from "@/components/forms/cover-image-positioner";
import { ImageUpload } from "@/components/forms/image-upload";
import { Field } from "@/components/forms/field";
import { PollsBuilder } from "@/components/forms/polls-builder";
import { PriceInput } from "@/components/forms/price-input";
import { Emoji } from "@/components/emoji";
import { DEFAULT_COVER_POS, parseCoverPos, serializeCoverPos, type CoverPos } from "@/lib/cover";
import type { PostEditData } from "@/lib/posts";

const initial: PostFormState = {};

// Stable callbacks for the hydration flag (useSyncExternalStore).
const subscribeNoop = () => () => {};
const snapshotTrue = () => true;
const snapshotFalse = () => false;

interface PostEditorProps {
  /** Publication this post belongs to (always passed for the back-link + per-post pricing). */
  publicationId: string;
  publicationSlug: string;
  perPostEnabled: boolean;
  /** Founder/co-owner publish directly; authors submit for review. */
  canPublishDirectly: boolean;
  /** Inline image/video uploads allowed (global postMediaEnabled kill switch). */
  mediaEnabled: boolean;
  /** Active tiers (name + level) so TIER gating is a pick, not a remembered number. */
  tierOptions: { name: string; level: number }[];
  /** When editing an existing post; omit for a new post. */
  post?: PostEditData;
}

/** What the local backup stores (legacy backups were a bare body string). */
interface DraftBackup {
  t: string;
  s: string;
  b: string;
}

export function PostEditor({ publicationId, publicationSlug, perPostEnabled, canPublishDirectly, mediaEnabled, tierOptions, post }: PostEditorProps) {
  const editing = !!post;
  const router = useRouter();
  // Keyed per post for edits; cleared only after a SUCCESSFUL save (clearing at
  // submit time would destroy the backup right before a rejected save tells the
  // user their text is kept on this device).
  const draftKey = editing ? `gnomestack:draft:edit:${post!.id}` : `gnomestack:draft:${publicationId}`;
  // Stale-write guard: the server rejects a save whose base no longer matches the
  // post's revisedAt (another tab or team member saved in between). Refreshed from
  // each successful save so consecutive saves in this tab never trip it.
  const [baseRevisedAt, setBaseRevisedAt] = useState(post?.revisedAt ?? "");
  // On publish the action returns a URL instead of server-redirecting; navigate
  // client-side with a refresh so the author lands on a freshly-rendered post rather
  // than a stale/empty Router Cache entry (readers clicking a link never hit this).
  const [state, action] = useActionState(async (prev: PostFormState, formData: FormData) => {
    const result = await (editing ? editPostAction : createPostAction)(prev, formData);
    if (result.savedRevisedAt) setBaseRevisedAt(result.savedRevisedAt);
    if (result.ok || result.redirect) {
      try {
        localStorage.removeItem(draftKey);
      } catch {}
    }
    if (result.redirect) {
      router.refresh();
      router.push(result.redirect);
    }
    return result;
  }, initial);
  const actionRef = useRef<HTMLInputElement>(null);
  // datetime-local values are zone-less; submitting them raw lets the SERVER's
  // timezone reinterpret them (UTC on Railway). The visible inputs are display
  // state only - hidden fields submit the real instant as ISO, parsed here in
  // the creator's browser where the local zone is known.
  const [freeAfterLocal, setFreeAfterLocal] = useState(toDatetimeLocal(post?.freeAfter ?? null));
  const [scheduledForLocal, setScheduledForLocal] = useState(toDatetimeLocal(post?.scheduledFor ?? null));
  // SSR computed these strings in the SERVER's zone, and React doesn't patch
  // input values at hydration - the datetime inputs are remounted (keyed) once
  // hydrated so the DOM picks up the client-zone state.
  const hydrated = useSyncExternalStore(subscribeNoop, snapshotTrue, snapshotFalse);
  const initialTitle = post?.title ?? "";
  const initialSubtitle = post?.subtitle ?? "";
  const initialBody = post?.body ?? "";
  const [title, setTitle] = useState(initialTitle);
  const [subtitle, setSubtitle] = useState(initialSubtitle);
  const [visibility, setVisibility] = useState(post?.visibility ?? "FREE");
  const [body, setBody] = useState(initialBody);
  const [cover, setCover] = useState(post?.coverImageUrl ?? "");
  const [coverPos, setCoverPos] = useState<CoverPos>(parseCoverPos(post?.coverPos ?? null));
  const showPositioner = /^(https?:\/\/|\/uploads\/)/.test(cover);
  const [showPreview, setShowPreview] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(0); // inline-media uploads in flight
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const canAttach = mediaEnabled;
  const published = post?.status === "PUBLISHED";
  const pending = post?.status === "PENDING_REVIEW";

  // Local backup against tab loss, for NEW posts and EDITS alike (losing an hour
  // of revisions on a live post hurts as much as losing a fresh draft). "Discard"
  // reverts to the server copy.
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(draftKey);
      if (!saved) return;
      let backup: DraftBackup;
      try {
        const parsed = JSON.parse(saved) as Partial<DraftBackup> | string;
        backup = typeof parsed === "string" ? { t: "", s: "", b: parsed } : { t: parsed.t ?? "", s: parsed.s ?? "", b: parsed.b ?? "" };
      } catch {
        backup = { t: "", s: "", b: saved }; // legacy bare-body backup
      }
      if (backup.b === initialBody && (backup.t === initialTitle || !backup.t) && (backup.s === initialSubtitle || !backup.s)) return;
      if (backup.t) setTitle(backup.t);
      if (backup.s) setSubtitle(backup.s);
      if (backup.b) setBody(backup.b);
      setRestored(true);
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    try {
      const dirty = title !== initialTitle || subtitle !== initialSubtitle || body !== initialBody;
      if (dirty && (title || subtitle || body)) {
        localStorage.setItem(draftKey, JSON.stringify({ t: title, s: subtitle, b: body } satisfies DraftBackup));
      } else {
        localStorage.removeItem(draftKey);
      }
    } catch {}
  }, [title, subtitle, body, draftKey, initialTitle, initialSubtitle, initialBody]);

  function discardBackup() {
    try {
      localStorage.removeItem(draftKey);
    } catch {}
    setTitle(initialTitle);
    setSubtitle(initialSubtitle);
    setBody(initialBody);
    setRestored(false);
  }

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
  function wrapSelection(marker: string, placeholder = "text") {
    const ta = textareaRef.current;
    if (!ta) {
      insertAtCursor(`${marker}${placeholder}${marker}`);
      return;
    }
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const selected = body.slice(start, end) || placeholder;
    setBody(body.slice(0, start) + marker + selected + marker + body.slice(end));
    const selStart = start + marker.length;
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(selStart, selStart + selected.length);
    });
  }

  /** Prefix the current line (heading and the like). */
  function linePrefix(prefix: string) {
    const ta = textareaRef.current;
    const pos = ta?.selectionStart ?? body.length;
    const lineStart = body.lastIndexOf("\n", Math.max(0, pos - 1)) + 1;
    setBody(body.slice(0, lineStart) + prefix + body.slice(lineStart));
    requestAnimationFrame(() => {
      ta?.focus();
      ta?.setSelectionRange(pos + prefix.length, pos + prefix.length);
    });
  }

  /**
   * Turn the selection (or a placeholder) into an attributed pull quote and
   * leave the attribution placeholder selected, so the writer types the real
   * name straight over it. A bare player name first in the attribution gets
   * the speaker's head rendered next to the quote (see src/lib/markdown.ts).
   */
  function insertQuote() {
    const ta = textareaRef.current;
    const attribution = "PlayerName, Their title";
    if (!ta) {
      insertAtCursor(`\n> Quote text.\n> -- ${attribution}\n`);
      return;
    }
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const selected = body.slice(start, end).trim() || "Quote text.";
    const quoted = selected
      .split("\n")
      .map((l) => `> ${l.trim()}`)
      .join("\n");
    const before = body.slice(0, start);
    const pad = before === "" || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
    const marker = "\n> -- ";
    setBody(before + pad + quoted + marker + attribution + "\n\n" + body.slice(end));
    const attStart = start + pad.length + quoted.length + marker.length;
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(attStart, attStart + attribution.length);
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
    const selected = body.slice(start, end) || "text";
    setBody(body.slice(0, start) + `[${selected}](https://)` + body.slice(end));
    const urlStart = start + selected.length + 3; // past "[selected]("
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(urlStart, urlStart + 8);
    });
  }

  // Upload one file via the shared /api/upload pipeline (kind=post) and insert its
  // Markdown at the cursor. The body stays plain Markdown; a PostMedia row is
  // reconciled from it on save.
  async function uploadOne(file: File) {
    setUploading((n) => n + 1);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("kind", "post");
      const res = await fetch("/api/upload", { method: "POST", body: fd });
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !data.url) setUploadError(data.error ?? "Upload failed.");
      else {
        insertAtCursor(`\n![](${data.url})\n`);
        setUploadError(null);
      }
    } catch {
      setUploadError("Upload failed. Try again.");
    } finally {
      setUploading((n) => n - 1);
    }
  }

  function addFiles(files: FileList | File[]) {
    if (!canAttach) return;
    for (const file of Array.from(files).filter((f) => f.size > 0)) {
      if (!isCommentMediaType(file.type)) {
        setUploadError("Use a PNG, JPG, WebP, or GIF image, or an MP4/WebM video.");
        continue;
      }
      if (file.size > POST_MEDIA_MAX_BYTES) {
        setUploadError("Each file must be under 8 MB.");
        continue;
      }
      setUploadError(null);
      void uploadOne(file);
    }
  }

  // Unique tier levels (a level can carry several named tiers) for the TIER select.
  const tierLevels = (() => {
    const m = new Map<number, string[]>();
    for (const t of tierOptions) m.set(t.level, [...(m.get(t.level) ?? []), t.name]);
    return [...m.entries()].sort((a, b) => a[0] - b[0]);
  })();

  return (
    <form action={action} className="space-y-5">
      {editing ? (
        <>
          <input type="hidden" name="postId" value={post!.id} />
          <input type="hidden" name="baseRevisedAt" value={baseRevisedAt} />
        </>
      ) : (
        <input type="hidden" name="publicationId" value={publicationId} />
      )}
      {/* Set by the Save Draft / Publish buttons just before submit. */}
      <input ref={actionRef} type="hidden" name="action" defaultValue="" />

      {restored && (
        <p className="text-xs text-[var(--gf-primary-dark)] font-medium">
          ↩ Restored unsaved changes from this device.{" "}
          <button type="button" onClick={discardBackup} className="gf-link">
            Discard them
          </button>
        </p>
      )}

      <Field label="Title">
        <input
          name="title"
          required
          minLength={3}
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="gf-input text-lg!"
          placeholder="A headline readers will click"
        />
      </Field>

      <Field label="Subtitle (optional)" hint="A short deck shown under the title and on cards.">
        <input
          name="subtitle"
          maxLength={300}
          value={subtitle}
          onChange={(e) => setSubtitle(e.target.value)}
          className="gf-input"
          placeholder="One more line of context"
        />
      </Field>

      <Field label="Cover image (optional)" hint="Upload an image (recommended, it stays forever), or paste a permanent link, then drag to frame it.">
        <input
          name="coverImageUrl"
          type="text"
          value={cover}
          onChange={(e) => {
            const v = e.target.value;
            setCover(v);
            // Keep the saved framing while the URL is unchanged; a new image needs fresh framing.
            setCoverPos(v === (post?.coverImageUrl ?? "") ? parseCoverPos(post?.coverPos ?? null) : DEFAULT_COVER_POS);
          }}
          className="gf-input"
          placeholder="Upload below, or paste a https:// link"
          autoComplete="off"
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
      {showPositioner && <CoverImagePositioner url={cover} value={coverPos} onChange={setCoverPos} />}
      <input type="hidden" name="coverPos" value={showPositioner ? (serializeCoverPos(coverPos) ?? "") : ""} />

      <div>
        <div className="flex items-center justify-between">
          <label className="gf-label">Body (Markdown)</label>
          <button
            type="button"
            onClick={() => setShowPreview((v) => !v)}
            className="text-xs gf-link"
          >
            {showPreview ? "Edit" : "Preview"}
          </button>
        </div>
        {!showPreview && (
          <div className="flex items-center gap-1 mb-1.5 flex-wrap">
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
            <ToolbarButton title="Attributed quote: the speaker's head shows when the attribution starts with their player name" onClick={insertQuote}>
              &quot; Quote
            </ToolbarButton>
            <ToolbarButton title="Insert a link" onClick={insertLink}>
              Link
            </ToolbarButton>
            <a
              href="https://www.markdownguide.org/basic-syntax/"
              target="_blank"
              rel="noopener noreferrer"
              className="ml-auto text-xs gf-link"
            >
              Markdown help ↗
            </a>
          </div>
        )}
        {showPreview ? (
          <div
            className="gf-card p-4 min-h-[16rem] prose"
            dangerouslySetInnerHTML={{ __html: body.trim() ? renderMarkdown(body) : "<p class='text-[var(--gf-faint)]'>Nothing to preview yet.</p>" }}
          />
        ) : (
          <div
            onDrop={
              canAttach
                ? (e) => {
                    e.preventDefault();
                    setDragOver(false);
                    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
                  }
                : undefined
            }
            onDragOver={
              canAttach
                ? (e) => {
                    e.preventDefault();
                    setDragOver(true);
                  }
                : undefined
            }
            onDragLeave={canAttach ? () => setDragOver(false) : undefined}
            className={clsx("relative rounded-md", dragOver && "ring-2 ring-[var(--gf-primary)]")}
          >
            <textarea
              ref={textareaRef}
              name="body"
              required
              rows={16}
              maxLength={100000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onPaste={
                canAttach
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
              placeholder={"Write in Markdown.\n\n## A heading\n\nA paragraph with **bold** and *italic* text, [links](https://example.com), and lists:\n\n- one\n- two"}
            />
            {dragOver && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-md bg-[var(--gf-surface)]/85 text-sm font-semibold text-[var(--gf-primary)]">
                Drop image or video
              </div>
            )}
          </div>
        )}
        {/* Keep the body in the form even while previewing. */}
        {showPreview && <input type="hidden" name="body" value={body} />}
        {canAttach && !showPreview && (
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept={POST_MEDIA_ACCEPT}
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
              title="Upload an image or video and insert it at the cursor"
              className="inline-flex items-center gap-1 rounded-md border border-[var(--gf-border)] px-2 py-1 text-xs font-medium text-[var(--gf-muted)] transition-colors hover:text-[var(--gf-text)]"
            >
              <Emoji e="🖼" /> Insert image / video
            </button>
            {uploading > 0 && <span className="text-xs text-[var(--gf-faint)]">Uploading</span>}
            {uploadError && <span className="text-xs text-[var(--gf-danger)]">{uploadError}</span>}
            <span className="ml-auto text-xs text-[var(--gf-faint)]">or drop / paste a file · up to 8 MB</span>
          </div>
        )}
      </div>

      <div className="pt-1">
        <label className="gf-label">Polls</label>
        <p className="text-xs text-[var(--gf-faint)] mb-2">
          Add polls readers can vote on. &quot;Insert into post&quot; drops a <code>[[poll:N]]</code> marker where the poll renders; polls without a marker show at the end of the post.
        </p>
        <PollsBuilder initialPolls={post?.polls} onInsertToken={(n) => insertAtCursor(`\n\n[[poll:${n}]]\n\n`)} />
      </div>

      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="Visibility" hint="Who can read the full post.">
          <select
            name="visibility"
            value={visibility}
            onChange={(e) => {
              setVisibility(e.target.value);
              // A cleared freeAfter must not silently resurrect across a
              // FREE save -> back-to-PAID flip in the same session.
              if (e.target.value === "FREE") setFreeAfterLocal("");
            }}
            className="gf-input"
          >
            <option value="FREE">Free - anyone can read</option>
            <option value="PAID">Paid - any active subscriber, pass, or unlock</option>
            <option value="TIER">Tier - subscribers at a minimum tier level</option>
          </select>
        </Field>

        {visibility === "TIER" &&
          (tierLevels.length > 0 ? (
            <Field label="Minimum tier" hint="Subscribers on this tier or higher can read it (passes and unlocks work too).">
              <select name="minTierLevel" defaultValue={post?.minTierLevel ?? tierLevels[0][0]} className="gf-input">
                {tierLevels.map(([level, names]) => (
                  <option key={level} value={level}>
                    {names.join(" / ")} (level {level}) and up
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <Field label="Minimum tier level" hint="No active tiers yet. Add one on the manage page, or readers can't buy this post.">
              <input name="minTierLevel" inputMode="numeric" defaultValue={post?.minTierLevel ?? ""} className="gf-input" placeholder="0" autoComplete="off" />
            </Field>
          ))}
      </div>

      {perPostEnabled && visibility !== "FREE" && (
        <Field label="Per-post unlock price (optional)" hint="Let readers buy just this post. Leave blank to not sell it individually.">
          <PriceInput name="unlockPrice" defaultValue={post?.unlockPrice ?? ""} className="max-w-xs" />
        </Field>
      )}

      {visibility !== "FREE" && (
        <Field
          label="Free for everyone after (optional)"
          hint="Subscribers and buyers get early access; at this time (your local time) the post unlocks for free for everyone. Leave blank to keep it paid."
        >
          <input
            key={hydrated ? "fa-local" : "fa-ssr"}
            type="datetime-local"
            value={freeAfterLocal}
            onChange={(e) => setFreeAfterLocal(e.target.value)}
            className="gf-input max-w-xs"
          />
          <input type="hidden" name="freeAfter" value={localToIso(freeAfterLocal)} />
        </Field>
      )}

      <Field label="Tags (optional)" hint="Up to 6 single-word topics, separated by spaces or commas.">
        <input
          name="tags"
          defaultValue={post?.tags?.join(", ") ?? ""}
          className="gf-input"
          placeholder="news, economy, election"
          autoComplete="off"
        />
      </Field>

      {canPublishDirectly && !published && (
        <Field label="Schedule (optional)" hint="Pick a future time (your local time), then use Schedule to auto-publish then.">
          <input
            key={hydrated ? "sf-local" : "sf-ssr"}
            type="datetime-local"
            value={scheduledForLocal}
            onChange={(e) => setScheduledForLocal(e.target.value)}
            className="gf-input max-w-xs"
          />
          <input type="hidden" name="scheduledFor" value={localToIso(scheduledForLocal)} />
        </Field>
      )}

      <div className="flex items-center gap-3 flex-wrap pt-2 border-t border-[var(--gf-border)]">
        <ActionButton actionRef={actionRef} value="draft" variant="plain" pendingLabel="Saving">
          {published ? "Save changes" : "Save draft"}
        </ActionButton>
        {!published && (
          <ActionButton actionRef={actionRef} value="publish" variant="primary" pendingLabel={canPublishDirectly ? "Publishing" : "Submitting"}>
            {canPublishDirectly ? "Publish" : "Submit for review"}
          </ActionButton>
        )}
        {!published && canPublishDirectly && (
          <ActionButton actionRef={actionRef} value="schedule" variant="plain" pendingLabel="Scheduling">
            Schedule
          </ActionButton>
        )}
        {pending && <span className="gf-badge gf-badge-gold">Awaiting review</span>}
        <Link href={`/dashboard/${publicationSlug}`} className="gf-link text-sm">
          ← Back to manage
        </Link>
        {state.error && <p className="text-[var(--gf-danger)] text-sm">{state.error}</p>}
        {state.ok && state.message && <p className="text-[var(--gf-primary-dark)] text-sm font-medium">{state.message}</p>}
      </div>
      {!published && !canPublishDirectly && (
        <p className="text-xs text-[var(--gf-faint)]">An owner or co-owner reviews your post before it goes live.</p>
      )}
    </form>
  );
}

/** ISO -> "YYYY-MM-DDTHH:mm" in the viewer's local time, for a datetime-local input. */
function toDatetimeLocal(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

/** "YYYY-MM-DDTHH:mm" (the browser's local zone) -> ISO instant for submission. */
function localToIso(local: string): string {
  if (!local) return "";
  const d = new Date(local);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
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

/** A submit button that stamps the hidden `action` field before the form submits. */
function ActionButton({
  actionRef,
  value,
  variant,
  pendingLabel,
  children,
}: {
  actionRef: React.RefObject<HTMLInputElement | null>;
  value: "draft" | "publish" | "schedule";
  variant: "primary" | "plain";
  pendingLabel: string;
  children: ReactNode;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      onClick={() => {
        if (actionRef.current) actionRef.current.value = value;
      }}
      className={clsx("gf-btn", variant === "primary" && "gf-btn-primary")}
    >
      {pending ? pendingLabel : children}
    </button>
  );
}
