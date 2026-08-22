"use client";

import Link from "next/link";
import { useActionState, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { clsx } from "clsx";
import { commentAction, deleteCommentAction, type PostFormState } from "@/lib/actions/posts";
import { AuthorName } from "@/components/author-name";
import { ReportButton } from "@/components/report-button";
import { McHead } from "@/components/mc-head";
import { SubmitButton } from "@/components/submit-button";
import type { CommentView } from "@/lib/posts";
import { Emoji } from "@/components/emoji";
import {
  COMMENT_MEDIA_ACCEPT,
  COMMENT_MEDIA_MAX_BYTES,
  COMMENT_MEDIA_MAX_PER_COMMENT,
  isCommentMediaType,
} from "@/lib/media";

const initial: PostFormState = {};

interface Attachment {
  url: string;
  type: string; // MIME
  bytes: number;
}

/**
 * Comment thread for a post. (The like/dislike control lives in PostReactions,
 * rendered just above this.) Delete is a plain void server action; posting a
 * comment uses useActionState for inline errors. `canModerate` (owner/admin) may
 * delete any comment; an author may delete their own. When `mediaEnabled`, the
 * comment box doubles as a drag-drop / paste / 📎 uploader for images + short
 * videos (see src/lib/media.ts for the limits).
 */
export function Comments({
  postId,
  comments,
  authed,
  viewerId,
  canModerate,
  stretchyAvatars,
  mediaEnabled,
  gated = false,
}: {
  postId: string;
  comments: CommentView[];
  authed: boolean;
  viewerId: string | null;
  canModerate: boolean;
  stretchyAvatars: boolean;
  mediaEnabled: boolean;
  /** The publication restricts commenting to paid readers, and this viewer isn't one. */
  gated?: boolean;
}) {
  const router = useRouter();
  const [, startTx] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0); // number of files currently in flight
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const canAttach = authed && mediaEnabled;

  // Post the comment, then on success clear the box + attachments and refresh the
  // thread. Doing this in the action callback (not an effect) keeps setState out
  // of render/effect lifecycles.
  const [state, action] = useActionState(async (prev: PostFormState, formData: FormData) => {
    const result = await commentAction(prev, formData);
    if (result.ok) {
      formRef.current?.reset();
      setAttachments([]);
      setUploadError(null);
      router.refresh();
    }
    return result;
  }, initial);

  async function uploadOne(file: File) {
    setUploading((n) => n + 1);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("kind", "comment");
      const res = await fetch("/api/upload", { method: "POST", body: fd });
      const data = (await res.json().catch(() => ({}))) as { url?: string; type?: string; size?: number; error?: string };
      if (!res.ok || !data.url) {
        setUploadError(data.error ?? "Upload failed.");
      } else {
        setAttachments((a) =>
          a.length >= COMMENT_MEDIA_MAX_PER_COMMENT ? a : [...a, { url: data.url!, type: data.type ?? file.type, bytes: data.size ?? file.size }],
        );
      }
    } catch {
      setUploadError("Upload failed. Try again.");
    } finally {
      setUploading((n) => n - 1);
    }
  }

  function addFiles(files: FileList | File[]) {
    if (!canAttach) return;
    const list = Array.from(files).filter((f) => f.size > 0);
    const room = COMMENT_MEDIA_MAX_PER_COMMENT - attachments.length;
    if (room <= 0) {
      setUploadError(`You can attach up to ${COMMENT_MEDIA_MAX_PER_COMMENT} files.`);
      return;
    }
    if (list.length > room) setUploadError(`You can attach up to ${COMMENT_MEDIA_MAX_PER_COMMENT} files.`);
    for (const file of list.slice(0, room)) {
      if (!isCommentMediaType(file.type)) {
        setUploadError("Attach a PNG, JPG, WebP, or GIF image, or an MP4/WebM video.");
        continue;
      }
      if (file.size > COMMENT_MEDIA_MAX_BYTES) {
        setUploadError("Each file must be under 8 MB.");
        continue;
      }
      setUploadError(null);
      void uploadOne(file);
    }
  }

  function remove(commentId: string) {
    const fd = new FormData();
    fd.set("commentId", commentId);
    startTx(async () => {
      await deleteCommentAction(fd);
      router.refresh();
    });
  }

  const roots = comments.filter((c) => c.parentId == null);
  const repliesOf = (id: string) => comments.filter((c) => c.parentId === id);
  const errorText = state.error ?? uploadError;

  return (
    <div className="space-y-6">
      <h2 className="text-lg font-bold">
        {comments.length.toLocaleString()} comment{comments.length === 1 ? "" : "s"}
      </h2>

      {authed && gated ? (
        <p className="text-sm text-[var(--gf-muted)] gf-inset px-4 py-3">
          Comments here are for paid readers (a subscription, pass, or unlock).
        </p>
      ) : authed ? (
        <form ref={formRef} action={action} className="space-y-2">
          <input type="hidden" name="postId" value={postId} />
          {canAttach && <input type="hidden" name="media" value={JSON.stringify(attachments)} />}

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
              name="body"
              aria-label="Write a comment"
              rows={3}
              maxLength={2000}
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
              placeholder={canAttach ? "Add a comment (drop or paste an image/video)" : "Add a comment"}
              className="gf-input"
            />
            {dragOver && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-md bg-[var(--gf-surface)]/85 text-sm font-semibold text-[var(--gf-primary)]">
                Drop image or video
              </div>
            )}
          </div>

          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {attachments.map((m, i) => (
                <div key={m.url} className="relative">
                  {m.type.startsWith("video/") ? (
                    <video src={m.url} muted className="h-16 w-16 rounded object-cover bg-black" />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={m.url} alt="" className="h-16 w-16 rounded object-cover" />
                  )}
                  <button
                    type="button"
                    onClick={() => setAttachments((a) => a.filter((_, j) => j !== i))}
                    aria-label="Remove attachment"
                    className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--gf-danger)] text-xs leading-none text-white"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {canAttach && (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={COMMENT_MEDIA_ACCEPT}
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
                    title="Attach an image or video"
                    aria-label="Attach an image or video"
                    className="text-lg leading-none text-[var(--gf-muted)] transition-colors hover:text-[var(--gf-text)]"
                  >
                    <Emoji e="📎" />
                  </button>
                </>
              )}
              {uploading > 0 && <span className="text-xs text-[var(--gf-faint)]">Uploading</span>}
              {errorText && <span className="truncate text-sm text-[var(--gf-danger)]">{errorText}</span>}
            </div>
            <SubmitButton variant="primary" className="text-sm! px-4! py-1.5!" pendingLabel="Posting" disabled={uploading > 0}>
              Post
            </SubmitButton>
          </div>
        </form>
      ) : (
        <p className="text-sm text-[var(--gf-muted)]">
          <Link href="/signin" className="gf-link">
            Sign in
          </Link>{" "}
          to comment.
        </p>
      )}

      {roots.length === 0 ? (
        <p className="text-sm text-[var(--gf-faint)]">No comments yet.</p>
      ) : (
        <ul className="space-y-5">
          {roots.map((c) => (
            <li key={c.id} className="space-y-3">
              <CommentRow comment={c} viewerId={viewerId} canModerate={canModerate} onDelete={remove} stretchyAvatars={stretchyAvatars} />
              {repliesOf(c.id).length > 0 && (
                <ul className="space-y-3 pl-9 border-l border-[var(--gf-border)]">
                  {repliesOf(c.id).map((r) => (
                    <li key={r.id}>
                      <CommentRow comment={r} viewerId={viewerId} canModerate={canModerate} onDelete={remove} stretchyAvatars={stretchyAvatars} />
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CommentRow({
  comment: c,
  viewerId,
  canModerate,
  stretchyAvatars,
  onDelete,
}: {
  comment: CommentView;
  viewerId: string | null;
  canModerate: boolean;
  stretchyAvatars: boolean;
  onDelete: (id: string) => void;
}) {
  const canDelete = canModerate || (viewerId != null && viewerId === c.authorId);
  return (
    // `items-start` keeps the avatar a fixed square; `items-stretch` (default flex)
    // lets it grow to the comment's height - the original "stretchy avatar" look,
    // opt-in per viewer.
    <div className={clsx("flex gap-3", stretchyAvatars ? "items-stretch" : "items-start")}>
      <McHead uuid={c.authorUuid} name={c.authorName} size={32} className="mt-0.5" />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap text-sm">
          <AuthorName name={c.authorName} cosmetics={c.authorCosmetics} className="font-semibold" />
          <span className="text-xs text-[var(--gf-faint)]">{new Date(c.createdAt).toLocaleDateString()}</span>
          {canDelete && (
            <button
              type="button"
              onClick={() => {
                if (window.confirm("Delete this comment? This can't be undone.")) onDelete(c.id);
              }}
              className="text-xs text-[var(--gf-faint)] hover:text-[var(--gf-danger)]"
            >
              Delete
            </button>
          )}
          {viewerId != null && viewerId !== c.authorId && <ReportButton targetType="COMMENT" targetId={c.id} compact />}
        </div>
        {c.body && <p className="text-sm mt-0.5 whitespace-pre-wrap break-words">{c.body}</p>}
        {c.media.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {c.media.map((m) =>
              m.kind === "VIDEO" ? (
                <video
                  key={m.id}
                  src={m.url}
                  controls
                  preload="metadata"
                  playsInline
                  className="max-h-80 max-w-full rounded-md border border-[var(--gf-border)] bg-black"
                />
              ) : (
                <a key={m.id} href={m.url} target="_blank" rel="noopener noreferrer" className="block">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={m.url}
                    alt=""
                    className="max-h-80 max-w-full rounded-md border border-[var(--gf-border)] object-contain"
                  />
                </a>
              ),
            )}
          </div>
        )}
      </div>
    </div>
  );
}
