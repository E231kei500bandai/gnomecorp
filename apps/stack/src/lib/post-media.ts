// Server-only reconciliation for inline post media. Inline images + videos live as
// ![](/uploads/<name>) references inside Post.body; the tracked PostMedia rows are
// derived from the body on every save so the moderation feed, kill switch, and file
// cleanup all work without changing how the body is stored or rendered.
//
// Reconcile model: the body is the source of truth. A newly-referenced upload
// becomes a row; a row whose URL no longer appears in the body is deleted and its
// file unlinked (so removing an image from a post actually frees the file - no
// orphan). A moderator's soft-removal (removedAt) is preserved as long as the body
// still references it. NOT client-safe: imports node:fs + the db.

import { promises as fs } from "fs";
import path from "path";
import { prisma } from "@/lib/db";
import { deleteUploadedFile } from "@/lib/uploads";
import { MIME_BY_EXT, kindForMime, type CommentMediaKind } from "@/lib/media";

const UPLOAD_DIR = process.env.UPLOAD_DIR || "/data/uploads";

// Same-origin upload references inside a body: /uploads/<name>. Global flag pulls
// every occurrence; we de-dupe + keep only known media extensions below.
const UPLOAD_REF_RE = /\/uploads\/[A-Za-z0-9._-]+/g;

export interface PostMediaRef {
  url: string;
  type: string;
  kind: CommentMediaKind;
}

/**
 * Pull the distinct same-origin media references out of a post body. Only files
 * with a known media extension (image or MP4/WebM) count - any other /uploads
 * reference is ignored. Order-preserving + de-duped.
 */
export function extractUploadRefs(body: string): PostMediaRef[] {
  const seen = new Set<string>();
  const out: PostMediaRef[] = [];
  for (const url of body.match(UPLOAD_REF_RE) ?? []) {
    if (seen.has(url)) continue;
    seen.add(url);
    const ext = url.split(".").pop()?.toLowerCase() ?? "";
    const type = MIME_BY_EXT[ext];
    const kind = type ? kindForMime(type) : null;
    if (type && kind) out.push({ url, type, kind });
  }
  return out;
}

/** Best-effort byte size of a stored upload (0 if it's gone / unreadable). */
async function fileBytes(url: string): Promise<number> {
  const m = /^\/uploads\/([A-Za-z0-9._-]+)$/.exec(url);
  if (!m || m[1].includes("..")) return 0;
  try {
    const st = await fs.stat(path.join(UPLOAD_DIR, m[1]));
    return st.size;
  } catch {
    return 0;
  }
}

/**
 * Reconcile the PostMedia rows for a post to exactly the media its body references.
 * Call after the post row is written (create + edit). Best-effort: a failure here
 * never breaks the save - the body still renders, only tracking lags.
 */
export async function syncPostMedia(postId: string, body: string): Promise<void> {
  try {
    const refs = extractUploadRefs(body);
    const referenced = new Set(refs.map((r) => r.url));
    const existing = await prisma.postMedia.findMany({ where: { postId }, select: { id: true, url: true } });
    const known = new Set(existing.map((m) => m.url));

    const toCreate = refs.filter((r) => !known.has(r.url));
    const toDelete = existing.filter((m) => !referenced.has(m.url));

    if (toCreate.length > 0) {
      const data = await Promise.all(
        toCreate.map(async (r) => ({ postId, url: r.url, type: r.type, kind: r.kind, bytes: await fileBytes(r.url) })),
      );
      await prisma.postMedia.createMany({ data, skipDuplicates: true });
    }
    if (toDelete.length > 0) {
      await prisma.postMedia.deleteMany({ where: { id: { in: toDelete.map((m) => m.id) } } });
      for (const m of toDelete) await deleteUploadedFile(m.url);
    }
  } catch (e) {
    console.error("syncPostMedia failed", postId, e);
  }
}

/** The set of soft-removed inline-media URLs for a post, to feed renderMarkdown's `removed`. */
export async function getRemovedPostMediaUrls(postId: string): Promise<Set<string>> {
  const rows = await prisma.postMedia.findMany({
    where: { postId, removedAt: { not: null } },
    select: { url: true },
  });
  return new Set(rows.map((r) => r.url));
}
