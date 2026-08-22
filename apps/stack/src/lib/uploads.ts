import { promises as fs } from "fs";
import path from "path";

// Server-only helpers for the upload volume. Mirrors the UPLOAD_DIR used by
// src/app/api/upload/route.ts and src/app/uploads/[file]/route.ts.
const UPLOAD_DIR = process.env.UPLOAD_DIR || "/data/uploads";

/**
 * Best-effort delete of a previously-uploaded file given its public URL
 * (/uploads/<name>). Used when a moderator removes comment media or a comment is
 * deleted. Validates the name (no path traversal); a missing file is not an error.
 */
const VARIANT_WIDTHS = [320, 640, 960, 1280, 1920, 2560];

export async function deleteUploadedFile(url: string): Promise<void> {
  const m = /^\/uploads\/([A-Za-z0-9._-]+)$/.exec(url.trim());
  if (!m || m[1].includes("..")) return;
  try {
    await fs.unlink(path.join(UPLOAD_DIR, m[1]));
  } catch (e) {
    // ENOENT (already gone) is fine; surface anything else but never throw.
    if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") {
      console.error("deleteUploadedFile failed", url, e);
    }
  }
  // Sweep any cached resize variants (see src/app/uploads/[file]/route.ts).
  for (const w of VARIANT_WIDTHS) {
    await fs.unlink(path.join(UPLOAD_DIR, ".cache", `${m[1]}.w${w}.webp`)).catch(() => {});
  }
}
