// Shared constants + helpers for user-uploaded comment media (images + short
// videos). Client-safe: NO node/fs imports, so both the comment composer and the
// server can import it. The server-only file-deletion helper lives in
// src/lib/uploads.ts.

export const COMMENT_MEDIA_MAX_BYTES = 8 * 1024 * 1024; // 8 MB, per image or video
export const COMMENT_MEDIA_MAX_PER_COMMENT = 4;

// MP4 + WebM only for user video (broad inline-playback support). We intentionally
// drop QuickTime/.mov here - it frequently won't play inline in Chrome/Firefox.
export const COMMENT_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const COMMENT_VIDEO_TYPES = ["video/mp4", "video/webm"] as const;
export const COMMENT_MEDIA_TYPES: readonly string[] = [...COMMENT_IMAGE_TYPES, ...COMMENT_VIDEO_TYPES];

// The accept="" attribute for the comment file picker / drag-drop.
export const COMMENT_MEDIA_ACCEPT = COMMENT_MEDIA_TYPES.join(",");

export type CommentMediaKind = "IMAGE" | "VIDEO";

/** Map a MIME type to our stored kind, or null if it isn't an allowed comment media type. */
export function kindForMime(type: string): CommentMediaKind | null {
  if ((COMMENT_IMAGE_TYPES as readonly string[]).includes(type)) return "IMAGE";
  if ((COMMENT_VIDEO_TYPES as readonly string[]).includes(type)) return "VIDEO";
  return null;
}

/** True if `type` is an image/video we accept on comments. */
export function isCommentMediaType(type: string): boolean {
  return kindForMime(type) !== null;
}

// --- Inline post media ------------------------------------------------------
// Images + short videos embedded inline in a post body (![](url) markdown) reuse
// the same accepted type set and per-file cap as comments. The validators above
// (kindForMime / isCommentMediaType) are the shared user-media check, and
// POST_MEDIA_URL_RE matches a same-origin upload reference pulled from a body.
export const POST_MEDIA_MAX_BYTES = COMMENT_MEDIA_MAX_BYTES;
export const POST_MEDIA_ACCEPT = COMMENT_MEDIA_ACCEPT;

/** Reverse of the upload route's EXT_BY_TYPE: a stored /uploads file extension -> MIME. */
export const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  webm: "video/webm",
};

/** A compact human size like "7.3 MB" for the admin feed. */
export function formatBytes(bytes: number): string {
  if (!bytes || bytes < 0) return "-";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}
