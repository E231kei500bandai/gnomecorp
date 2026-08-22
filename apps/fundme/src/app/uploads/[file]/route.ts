import { NextResponse } from "next/server";
import { createReadStream } from "node:fs";
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import { Readable } from "node:stream";
import path from "node:path";
import crypto from "node:crypto";
import sharp from "sharp";
import { DENIED_CRAWLERS } from "@/lib/crawlers";

// Serve an uploaded image/video from the persistent volume. Supports HTTP Range
// (206 Partial Content) so <video> can stream + seek instead of buffering whole.
//
// Images also support `?w=<width>`: a whitelisted-width WebP variant, resized
// once with sharp and cached on the volume under .cache/, so campaign cards stop
// shipping multi-megabyte originals (the home page was 15 MB of covers). GIFs and
// video always serve the original.
export const runtime = "nodejs";

const UPLOAD_DIR = process.env.UPLOAD_DIR || "/data/uploads";
const CACHE_DIR = path.join(UPLOAD_DIR, ".cache");
const VARIANT_WIDTHS = new Set([320, 640, 960, 1280, 1920, 2560]);

const TYPE_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
};
// Formats sharp can resize without losing anything that matters (GIF animation excluded).
const RESIZABLE = new Set(["png", "jpg", "jpeg", "webp"]);

function webStream(full: string, opts?: { start: number; end: number }): ReadableStream<Uint8Array> {
  return Readable.toWeb(createReadStream(full, opts)) as unknown as ReadableStream<Uint8Array>;
}

const IMMUTABLE = "public, max-age=31536000, immutable";

// Variants persist to the volume, so libvips' in-memory operation cache can only
// hold work that never repeats; drop it, and resize one image at a time so a cold
// page of covers cannot stack concurrent multi-megapixel decodes into RSS.
sharp.cache(false);
sharp.concurrency(1);

/** Serve (building on first request) a cached WebP variant at a whitelisted width. */
async function serveVariant(full: string, file: string, width: number): Promise<NextResponse | null> {
  const cached = path.join(CACHE_DIR, `${file}.w${width}.webp`);
  try {
    const s = await stat(cached);
    return new NextResponse(webStream(cached), {
      status: 200,
      headers: { "Content-Type": "image/webp", "Cache-Control": IMMUTABLE, "Content-Length": String(s.size), "X-Content-Type-Options": "nosniff" },
    });
  } catch {
    // not cached yet
  }
  try {
    const buf = await sharp(full)
      .rotate() // honour EXIF orientation
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: 78 })
      .toBuffer();
    // Write-then-rename so a concurrent first hit never reads a half-written file.
    await mkdir(CACHE_DIR, { recursive: true });
    const tmp = path.join(CACHE_DIR, `.${crypto.randomUUID()}.tmp`);
    await writeFile(tmp, buf);
    await rename(tmp, cached).catch(() => {}); // a parallel request may have won the race
    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: { "Content-Type": "image/webp", "Cache-Control": IMMUTABLE, "Content-Length": String(buf.length), "X-Content-Type-Options": "nosniff" },
    });
  } catch (e) {
    // Corrupt source or sharp failure: fall back to the original.
    console.error("variant resize failed", file, width, e);
    return null;
  }
}

export async function GET(req: Request, { params }: { params: Promise<{ file: string }> }) {
  // The proxy matcher exempts uploads/ (video range requests skip it), so the
  // crawler refusal is repeated here: denied agents replay known media URLs long
  // after page HTML starts 403ing, and media is where the bytes are.
  if (DENIED_CRAWLERS.test(req.headers.get("user-agent") ?? "")) {
    return new NextResponse(null, { status: 403 });
  }
  const { file } = await params;
  // Only a bare filename (no path traversal).
  if (!/^[A-Za-z0-9._-]+$/.test(file) || file.includes("..")) return new NextResponse("Not found", { status: 404 });
  const ext = file.split(".").pop()?.toLowerCase() ?? "";
  const type = TYPE_BY_EXT[ext];
  if (!type) return new NextResponse("Not found", { status: 404 });

  const full = path.join(UPLOAD_DIR, file);
  let size: number;
  try {
    size = (await stat(full)).size;
  } catch {
    return new NextResponse("Not found", { status: 404 });
  }

  // Sized image variant?
  const wRaw = new URL(req.url).searchParams.get("w");
  if (wRaw && RESIZABLE.has(ext)) {
    const w = Number(wRaw);
    if (VARIANT_WIDTHS.has(w)) {
      const res = await serveVariant(full, file, w);
      if (res) return res;
    }
    // Unknown width or resize failure: fall through to the original.
  }

  const base: Record<string, string> = {
    "Content-Type": type,
    "Cache-Control": IMMUTABLE,
    "Accept-Ranges": "bytes",
    // The filename's extension is server-generated from a MIME allowlist, but be
    // explicit: never let a browser sniff user-uploaded bytes into another type.
    "X-Content-Type-Options": "nosniff",
  };

  // Honour a single byte range (what <video> sends) and reply 206 Partial Content.
  const rangeHeader = req.headers.get("range");
  const m = rangeHeader ? /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim()) : null;
  if (m && (m[1] || m[2])) {
    let start = m[1] ? parseInt(m[1], 10) : 0;
    let end = m[2] ? parseInt(m[2], 10) : size - 1;
    if (!Number.isFinite(start) || start < 0) start = 0;
    if (!Number.isFinite(end) || end >= size) end = size - 1;
    if (start > end || start >= size) {
      return new NextResponse("Range not satisfiable", { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    }
    return new NextResponse(webStream(full, { start, end }), {
      status: 206,
      headers: { ...base, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) },
    });
  }

  return new NextResponse(webStream(full), { status: 200, headers: { ...base, "Content-Length": String(size) } });
}
