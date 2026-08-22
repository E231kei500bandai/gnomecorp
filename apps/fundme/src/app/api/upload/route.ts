import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import { getCurrentUser } from "@/lib/auth";
import { isSiteAdmin } from "@/lib/rbac";
import { rateLimit } from "@/lib/ratelimit";

// Accept an upload, store it on the persistent volume (/data/uploads), and return
// a durable same-origin URL served by /uploads/[file] (which supports HTTP Range
// for video streaming). Images are open to any signed-in user (5 MB); video is
// admin-only (64 MB) and drives the featured-media banner.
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
  if (!rateLimit(`upload:${user.id}`, 30, 60_000).ok) {
    return NextResponse.json({ error: "Too many uploads. Slow down a moment." }, { status: 429 });
  }

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "No file received." }, { status: 400 });

  const ext = EXT_BY_TYPE[file.type];
  if (!ext) return NextResponse.json({ error: "Use a PNG, JPG, WebP, or GIF image, or an MP4/WebM video." }, { status: 400 });

  // Images open to anyone; video is admin-only (larger cap).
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
