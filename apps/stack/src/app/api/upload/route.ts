import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import { getCurrentUser } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { getSiteSettings } from "@/lib/site-settings";
import { COMMENT_MEDIA_MAX_BYTES, POST_MEDIA_MAX_BYTES, isCommentMediaType } from "@/lib/media";
import { isSiteAdmin } from "@/lib/rbac";
import { isLockedOut } from "@/lib/moderation";

// Accept an upload, store it on the persistent volume (/data/uploads), and return
// a durable same-origin URL served by /uploads/[file] (which supports HTTP Range
// for video streaming). Three contexts via the `kind` field:
//   - "cover" (default): image (any signed-in user) or video (admins only, 64 MB)
//     - covers, logos, the featured banner.
//   - "comment": image or MP4/WebM video for any signed-in user, 8 MB, gated by
//     the SiteSettings.commentMediaEnabled kill switch.
//   - "post": inline post-body image or MP4/WebM video for any signed-in author,
//     8 MB, gated by the SiteSettings.postMediaEnabled kill switch.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UPLOAD_DIR = process.env.UPLOAD_DIR || "/data/uploads";
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_VIDEO_BYTES = 64 * 1024 * 1024;
const EXT_BY_TYPE: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
};

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Sign in to upload." }, { status: 401 });
  if (isLockedOut(user.moderation)) return NextResponse.json({ error: "Your account is suspended." }, { status: 403 });
  if (!rateLimit(`upload:${user.id}`, 30, 60_000).ok) {
    return NextResponse.json({ error: "Too many uploads. Wait a moment and try again." }, { status: 429 });
  }

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "No file received." }, { status: 400 });
  const kind = String(form?.get("kind") ?? "cover");

  const ext = EXT_BY_TYPE[file.type];
  if (!ext) {
    return NextResponse.json({ error: "Use a PNG, JPG, WebP, or GIF image, or an MP4/WebM video." }, { status: 400 });
  }

  if (kind === "comment") {
    // Comment attachments: open to any signed-in user, image + MP4/WebM only,
    // 8 MB cap, and only while the global kill switch is on.
    const settings = await getSiteSettings();
    if (!(settings?.commentMediaEnabled ?? true)) {
      return NextResponse.json({ error: "Image and video uploads are turned off right now." }, { status: 403 });
    }
    if (!isCommentMediaType(file.type)) {
      return NextResponse.json({ error: "Attach a PNG, JPG, WebP, or GIF image, or an MP4/WebM video." }, { status: 400 });
    }
    if (file.size > COMMENT_MEDIA_MAX_BYTES) {
      return NextResponse.json({ error: "Each file must be under 8 MB." }, { status: 400 });
    }
  } else if (kind === "post") {
    // Inline post media: any signed-in author, image + MP4/WebM, 8 MB cap, only
    // while the global kill switch is on. Tracked via PostMedia on save.
    const settings = await getSiteSettings();
    if (!(settings?.postMediaEnabled ?? true)) {
      return NextResponse.json({ error: "Inline image and video uploads are turned off right now." }, { status: 403 });
    }
    if (!isCommentMediaType(file.type)) {
      return NextResponse.json({ error: "Use a PNG, JPG, WebP, or GIF image, or an MP4/WebM video." }, { status: 400 });
    }
    if (file.size > POST_MEDIA_MAX_BYTES) {
      return NextResponse.json({ error: "Each file must be under 8 MB." }, { status: 400 });
    }
  } else {
    // Covers / banners: images open to anyone, video is admin-only (larger cap).
    const isVideo = file.type.startsWith("video/");
    if (isVideo && !isSiteAdmin(user.role)) {
      return NextResponse.json({ error: "Only admins can upload video." }, { status: 403 });
    }
    const maxBytes = isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
    if (file.size > maxBytes) {
      return NextResponse.json(
        { error: isVideo ? "Video must be under 64 MB." : "Image must be under 5 MB." },
        { status: 400 },
      );
    }
  }

  const buf = Buffer.from(await file.arrayBuffer());
  const name = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}.${ext}`;
  try {
    await fs.mkdir(UPLOAD_DIR, { recursive: true });
    await fs.writeFile(path.join(UPLOAD_DIR, name), buf);
  } catch (e) {
    console.error("upload write failed", e);
    return NextResponse.json({ error: "Could not save the file. Try again." }, { status: 500 });
  }
  return NextResponse.json({ url: `/uploads/${name}`, type: file.type, size: file.size });
}
