import "@/lib/server-guard";
import sharp, { type Metadata, type Sharp } from "sharp";
import {
  MAX_ANIMATED_FRAMES,
  MAX_ANIMATED_IMAGE_BYTES,
  MAX_ANIMATED_INPUT_BYTES,
  MAX_DECODE_PIXELS,
} from "./constants";
import { type CropPosition, normalizeCropPosition } from "./crop";

/**
 * Server-side animated resize. An advertiser can upload an animated GIF/WebP at any
 * size; this scales it to fill the fixed slot (cover fit, centered) and re-encodes it
 * so it stays animated, instead of the client canvas flattening it to one frame.
 *
 * This is the ONLY place the estate decodes an untrusted image on the server, so it is
 * fenced hard: a pre-decode byte cap, an input-pixel limit handed to libvips, a
 * metadata-first frame + total-pixel check (a small file can declare a huge animation),
 * single-threaded libvips, and a wall-clock timeout. sharp is imported server-only and
 * never reaches the client bundle or the money/worker paths.
 */

// libvips uses one thread per operation (this line), but that does NOT serialize
// separate calls. Distinct resizes are serialized by runSerialized() below, so a burst
// of uploads queues instead of piling non-cancellable native jobs onto the libuv
// threadpool this process also uses for the money/ledger/outbox HTTP paths.
sharp.concurrency(1);
sharp.cache(false);

const REENCODE_TIMEOUT_MS = 15_000;

// Process-wide gate: at most ONE animated resize decodes at a time; further requests
// queue up to MAX_REENCODE_QUEUE and are then turned away, so image work can never
// starve the money paths sharing this process. A timeout cannot cancel libvips, so the
// slot is held until the native job truly finishes (only then does the next one start).
const MAX_REENCODE_QUEUE = 4;
let reencodeRunning = false;
const reencodeQueue: Array<() => void> = [];

function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      reencodeRunning = true;
      // Dispatch via Promise.resolve().then so a SYNCHRONOUS throw in fn still becomes a
      // rejection that runs the release below, rather than skipping .finally and wedging
      // the gate (or crashing the shared process from a queued job's .finally).
      Promise.resolve()
        .then(fn)
        .then(resolve, reject)
        .finally(() => {
          reencodeRunning = false;
          reencodeQueue.shift()?.();
        });
    };
    if (!reencodeRunning) start();
    else if (reencodeQueue.length >= MAX_REENCODE_QUEUE) reject(new ReencodeError("The image resizer is busy right now. Try again in a moment."));
    else reencodeQueue.push(start);
  });
}

/** A libvips-friendly cover resize of an animated image, re-encoded under the output cap. */
export async function reencodeAnimatedToSlot(
  input: Uint8Array,
  mime: string,
  targetW: number,
  targetH: number,
  position: string = "centre",
): Promise<{ bytes: Uint8Array<ArrayBuffer>; mime: string }> {
  // Cheap guards run before we take a slot: no native work touches an oversized or
  // non-animatable input.
  if (input.byteLength > MAX_ANIMATED_INPUT_BYTES) {
    throw new ReencodeError(`This animation is over ${Math.round(MAX_ANIMATED_INPUT_BYTES / (1024 * 1024))} MB. Use a smaller file.`);
  }
  if (mime !== "image/gif" && mime !== "image/webp") {
    throw new ReencodeError("Only animated GIF or WebP can be resized while keeping the animation.");
  }
  const pos = normalizeCropPosition(position);
  return withTimeout(runSerialized(() => reencode(input, mime, targetW, targetH, pos)), REENCODE_TIMEOUT_MS);
}

export class ReencodeError extends Error {}

async function reencode(
  input: Uint8Array,
  mime: string,
  targetW: number,
  targetH: number,
  position: CropPosition,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; mime: string }> {
  const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  let meta: Metadata;
  try {
    meta = await sharp(buf, { animated: true, limitInputPixels: MAX_DECODE_PIXELS }).metadata();
  } catch {
    throw new ReencodeError("We could not read this animation. Re-export it and try again.");
  }

  const frames = meta.pages ?? 1;
  const pageH = meta.pageHeight ?? meta.height ?? 0;
  const width = meta.width ?? 0;
  if (frames < 2) throw new ReencodeError("This file is not animated. Upload it as a normal banner.");
  if (frames > MAX_ANIMATED_FRAMES) {
    throw new ReencodeError(`This animation has ${frames} frames (max ${MAX_ANIMATED_FRAMES}). Shorten the loop, then upload again.`);
  }
  if (!width || !pageH || width * pageH * frames > MAX_DECODE_PIXELS) {
    throw new ReencodeError("This animation is too large to resize. Use a smaller one, then upload again.");
  }

  // Cover-fit each frame to the slot at the chosen focal point (sharp resize is
  // page-aware for animated input; fixed gravities keep every frame).
  const pipeline = () =>
    sharp(buf, { animated: true, limitInputPixels: MAX_DECODE_PIXELS }).resize(targetW, targetH, {
      fit: "cover",
      position,
    });

  const outMime = mime; // keep the family: gif -> gif, webp -> animated webp
  // Try progressively cheaper encodings until the output fits the served-bytes cap.
  const attempts: (() => Sharp)[] =
    outMime === "image/webp"
      ? [
          () => pipeline().webp({ quality: 75, effort: 4, loop: meta.loop ?? 0 }),
          () => pipeline().webp({ quality: 50, effort: 4, loop: meta.loop ?? 0 }),
        ]
      : [
          () => pipeline().gif({ loop: meta.loop ?? 0 }),
          () => pipeline().gif({ colours: 64, dither: 0.5, loop: meta.loop ?? 0 }),
        ];

  let out: Buffer | null = null;
  for (const make of attempts) {
    let buffer: Buffer;
    try {
      buffer = await make().toBuffer();
    } catch {
      throw new ReencodeError("We could not resize this animation. Re-export it and try again.");
    }
    if (buffer.byteLength <= MAX_ANIMATED_IMAGE_BYTES) {
      out = buffer;
      break;
    }
    out = buffer; // remember the smallest attempt so the error can report it
  }
  if (!out || out.byteLength > MAX_ANIMATED_IMAGE_BYTES) {
    throw new ReencodeError(`This animation is still over ${Math.round(MAX_ANIMATED_IMAGE_BYTES / 1024)} KB after resizing. Use fewer frames or a simpler image.`);
  }

  const bytes = new Uint8Array(out.byteLength);
  bytes.set(out);
  return { bytes: bytes as Uint8Array<ArrayBuffer>, mime: outMime };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new ReencodeError("Resizing this animation took too long. Use a smaller one.")), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}
