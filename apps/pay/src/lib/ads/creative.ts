import { MAX_ANIMATED_FRAMES, MAX_ANIMATED_IMAGE_BYTES, MAX_ANIMATED_PIXELS, MAX_IMAGE_BYTES } from "./constants";

/**
 * Creative image validation. We sniff the real format from the file's magic bytes
 * rather than trusting the client-declared MIME. The asset is served back to
 * browsers, so the stored content-type must match the actual bytes. Unknown
 * signatures are rejected.
 */

export const ALLOWED_IMAGE_MIME = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;

/** Return the real image MIME from magic bytes, or null if not an allowed image. */
export function sniffImageMime(b: Uint8Array): string | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "image/gif";
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && // RIFF
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 // WEBP
  )
    return "image/webp";
  return null;
}

export interface ValidatedImage {
  bytes: Uint8Array<ArrayBuffer>;
  mime: string;
}

/** Validate an uploaded creative image (size + real format). Returns an error string or the bytes+mime. */
export function validateImage(bytes: Uint8Array<ArrayBuffer>): { error: string } | ValidatedImage {
  // Animated creatives are stored verbatim (to keep their animation) under a higher
  // cap than a flat static banner. Detection is by bytes, never by the client's
  // declared type, so the cap cannot be gamed by mislabeling.
  const cap = isAnimatedImage(bytes) ? MAX_ANIMATED_IMAGE_BYTES : MAX_IMAGE_BYTES;
  if (bytes.length > cap) {
    return { error: `Image is over ${Math.round(cap / 1024)} KB.` };
  }
  const mime = sniffImageMime(bytes);
  if (!mime) return { error: "Image must be a PNG, JPEG, GIF, or WEBP." };
  return { bytes, mime };
}

/**
 * Is this an ANIMATED container (multi-frame GIF or animated WebP)? Structural, by
 * bytes only - never the GIF89a version string or the file extension. Fully
 * bounds-checked and dep-free (same hand-rolled style as readImageDimensions); a
 * malformed/truncated buffer returns false (it then takes the static path: smaller
 * cap, exact-size gate, human review - safe). Isomorphic: the client uses it to route
 * an upload; the server uses it to pick the byte cap and gate decoded cost.
 */
export function isAnimatedImage(b: Uint8Array): boolean {
  // GIF: animated iff it holds two or more image frames.
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) {
    return gifFrameCount(b) >= 2;
  }
  // WebP: only the extended (VP8X) form animates, flagged by the ANIM bit (0x02) in
  // the VP8X flags byte at offset 20.
  if (
    b.length >= 21 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && // RIFF
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 && // WEBP
    b[12] === 0x56 && b[13] === 0x50 && b[14] === 0x38 && b[15] === 0x58 // VP8X
  ) {
    return (b[20] & 0x02) !== 0;
  }
  return false;
}

/**
 * Count the frames of an animated container (GIF image descriptors / WebP ANMF
 * chunks). Bounded block/chunk walk; returns -1 on truncation or an iteration
 * overflow so the server gate can FAIL CLOSED (reject an animation it cannot fully
 * account for) rather than store an unbounded asset. Only meaningful when
 * isAnimatedImage is true.
 */
export function countAnimatedFrames(b: Uint8Array): number {
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) {
    return gifFrameCount(b);
  }
  if (
    b.length >= 16 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) {
    return webpAnmfCount(b);
  }
  return 0;
}

const WALK_ITER_CAP = 200_000;

/** Skip a GIF sub-block chain ([len][len bytes]... terminated by 0x00). Returns the
 * offset just past the terminator, or -1 on truncation. */
function skipGifSubBlocks(b: Uint8Array, p: number): number {
  let iter = 0;
  while (p < b.length) {
    if (++iter > WALK_ITER_CAP) return -1;
    const len = b[p++];
    if (len === 0) return p; // block terminator
    p += len;
  }
  return -1; // ran off the end without a terminator
}

/** Frame count for a GIF (number of Image Descriptors, 0x2C), or -1 if the block
 * stream is malformed/truncated. Decode-free and iteration-bounded. */
function gifFrameCount(b: Uint8Array): number {
  if (b.length < 13) return -1;
  const packed = b[10];
  let p = 13;
  if (packed & 0x80) p += 3 * (1 << ((packed & 7) + 1)); // skip the Global Color Table
  let frames = 0;
  let iter = 0;
  while (p < b.length) {
    if (++iter > WALK_ITER_CAP) return -1;
    const block = b[p++];
    if (block === 0x3b) return frames; // trailer
    if (block === 0x21) {
      // Extension: skip the label byte, then its sub-block chain.
      if (p >= b.length) return -1;
      p++;
      p = skipGifSubBlocks(b, p);
      if (p < 0) return -1;
    } else if (block === 0x2c) {
      // Image Descriptor: 9 bytes, then an optional Local Color Table, then image data.
      if (p + 9 > b.length) return -1;
      const imgPacked = b[p + 8];
      p += 9;
      if (imgPacked & 0x80) p += 3 * (1 << ((imgPacked & 7) + 1)); // local color table
      if (p >= b.length) return -1;
      p++; // LZW minimum code size
      p = skipGifSubBlocks(b, p);
      if (p < 0) return -1;
      frames++;
      // Enough to know it is over the cap; stop before an adversarial frame count.
      if (frames > MAX_ANIMATED_FRAMES) return frames;
    } else {
      return -1; // unknown block => malformed
    }
  }
  return -1; // no trailer => truncated
}

/** Count ANMF (animation frame) chunks in a WebP RIFF stream, or -1 on a malformed
 * chunk table. Decode-free and iteration-bounded. */
function webpAnmfCount(b: Uint8Array): number {
  let p = 12; // first chunk after "RIFF"<size>"WEBP"
  let count = 0;
  let iter = 0;
  while (p + 8 <= b.length) {
    if (++iter > WALK_ITER_CAP) return -1;
    const isAnmf = b[p] === 0x41 && b[p + 1] === 0x4e && b[p + 2] === 0x4d && b[p + 3] === 0x46; // "ANMF"
    const size = (b[p + 4] | (b[p + 5] << 8) | (b[p + 6] << 16) | (b[p + 7] << 24)) >>> 0;
    p += 8 + size + (size & 1); // payload, padded to an even boundary
    if (p < 0 || p > b.length + 1) return -1; // chunk claims to run past the buffer
    if (isAnmf) {
      count++;
      if (count > MAX_ANIMATED_FRAMES) return count;
    }
  }
  return count;
}

/**
 * Read an image's pixel dimensions from its header only (no decode, no deps). Bounds
 * every read and returns null on any truncated / unrecognized buffer. Client-safe:
 * the banner uploader uses it for the exact-size fast path, and the server uses it to
 * enforce slot dimensions (see validateImageForSize). Isomorphic to the magic-byte
 * set sniffImageMime recognizes.
 */
export function readImageDimensions(b: Uint8Array): { width: number; height: number } | null {
  // PNG: 8-byte signature, then IHDR with big-endian width@16, height@20.
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const width = ((b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19]) >>> 0;
    const height = ((b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23]) >>> 0;
    return width && height ? { width, height } : null;
  }
  // GIF: little-endian width@6, height@8 in the logical-screen descriptor.
  if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) {
    return { width: b[6] | (b[7] << 8), height: b[8] | (b[9] << 8) };
  }
  // JPEG: walk the marker chain to the first SOF (which carries the frame size).
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    let i = 2;
    for (let iter = 0; iter < 64; iter++) {
      if (i + 1 >= b.length || b[i] !== 0xff) return null;
      while (i < b.length && b[i] === 0xff) i++; // skip fill bytes
      if (i >= b.length) return null;
      const marker = b[i];
      i++;
      // Standalone markers (SOI/EOI/RSTn/TEM) carry no length payload.
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) continue;
      if (i + 1 >= b.length) return null;
      const segLen = (b[i] << 8) | b[i + 1];
      if (segLen < 2) return null;
      // SOF markers 0xC0-0xCF except DHT(C4), JPG(C8), DAC(CC).
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        if (i + 6 >= b.length) return null;
        const height = (b[i + 3] << 8) | b[i + 4];
        const width = (b[i + 5] << 8) | b[i + 6];
        return width && height ? { width, height } : null;
      }
      i += segLen;
    }
    return null;
  }
  // WEBP: RIFF....WEBP, then a size chunk (VP8 lossy / VP8L lossless / VP8X extended).
  if (
    b.length >= 16 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) {
    const fourcc = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (fourcc === "VP8 " && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
      return { width: (b[26] | (b[27] << 8)) & 0x3fff, height: (b[28] | (b[29] << 8)) & 0x3fff };
    }
    if (fourcc === "VP8L" && b.length >= 25 && b[20] === 0x2f) {
      const bits = (b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)) >>> 0;
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (fourcc === "VP8X" && b.length >= 30) {
      const width = ((b[24] | (b[25] << 8) | (b[26] << 16)) >>> 0) + 1;
      const height = ((b[27] | (b[28] << 8) | (b[29] << 16)) >>> 0) + 1;
      return { width, height };
    }
    return null;
  }
  return null;
}

/**
 * Validate an uploaded banner AND enforce it is exactly the target slot size. This
 * is the authoritative gate: even a hand-crafted multipart POST that skips the crop
 * editor cannot store a wrong-size or unparseable banner.
 */
export function validateImageForSize(
  bytes: Uint8Array<ArrayBuffer>,
  targetW: number,
  targetH: number,
): { error: string } | ValidatedImage {
  const base = validateImage(bytes);
  if ("error" in base) return base;
  const dim = readImageDimensions(bytes);
  if (!dim) return { error: "We could not read this image's size. Re-crop it with the banner tool and upload again." };
  if (dim.width !== targetW || dim.height !== targetH) {
    return { error: `This banner is ${dim.width}x${dim.height}, but the slot needs exactly ${targetW}x${targetH}. Use the crop tool to fit it, then upload.` };
  }
  // An animated creative is stored verbatim, so nothing downstream ever decodes it to
  // bound its cost. Gate the decoded weight here (frames + total pixels) with a
  // decode-free walk that FAILS CLOSED, so a small-bytes frame bomb cannot be stored
  // and then animated in every viewer.
  if (isAnimatedImage(bytes)) {
    const frames = countAnimatedFrames(bytes);
    if (frames < 2 || frames > MAX_ANIMATED_FRAMES) {
      return { error: `This animated banner has ${frames < 2 ? "an unreadable" : "too long an"} animation. Keep it under ${MAX_ANIMATED_FRAMES} frames and re-export it.` };
    }
    if (dim.width * dim.height * frames > MAX_ANIMATED_PIXELS) {
      return { error: "This animation is too heavy to run as an ad. Use fewer frames, then upload again." };
    }
  }
  return base;
}
