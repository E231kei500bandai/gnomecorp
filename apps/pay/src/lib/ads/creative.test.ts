import { describe, expect, it } from "vitest";
import { countAnimatedFrames, isAnimatedImage, readImageDimensions, validateImageForSize } from "./creative";

// --- minimal valid headers (only the bytes the parser reads) ---

function png(w: number, h: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); // signature
  b.set([0x00, 0x00, 0x00, 0x0d], 8); // IHDR length
  b.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  b.set([(w >>> 24) & 255, (w >>> 16) & 255, (w >>> 8) & 255, w & 255], 16);
  b.set([(h >>> 24) & 255, (h >>> 16) & 255, (h >>> 8) & 255, h & 255], 20);
  return b;
}

function gif(w: number, h: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(10);
  b.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]); // "GIF89a"
  b.set([w & 255, (w >>> 8) & 255, h & 255, (h >>> 8) & 255], 6);
  return b;
}

function jpeg(w: number, h: number): Uint8Array<ArrayBuffer> {
  // SOI, then a SOF0 segment carrying the frame size.
  return new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xc0, // SOF0
    0x00, 0x11, // segment length
    0x08, // precision
    (h >>> 8) & 255, h & 255,
    (w >>> 8) & 255, w & 255,
    0x03, 0x01, 0x22, 0x00, // components (unread)
  ]);
}

function webpVp8(w: number, h: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(30);
  b.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  b.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  b.set([0x56, 0x50, 0x38, 0x20], 12); // "VP8 "
  b.set([0x9d, 0x01, 0x2a], 23); // start code
  b.set([w & 0xff, (w >>> 8) & 0x3f], 26);
  b.set([h & 0xff, (h >>> 8) & 0x3f], 28);
  return b;
}

function webpVp8l(w: number, h: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(25);
  b.set([0x52, 0x49, 0x46, 0x46], 0);
  b.set([0x57, 0x45, 0x42, 0x50], 8);
  b.set([0x56, 0x50, 0x38, 0x4c], 12); // "VP8L"
  b[20] = 0x2f;
  const bits = ((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14);
  b[21] = bits & 0xff;
  b[22] = (bits >>> 8) & 0xff;
  b[23] = (bits >>> 16) & 0xff;
  b[24] = (bits >>> 24) & 0xff;
  return b;
}

function webpVp8x(w: number, h: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(30);
  b.set([0x52, 0x49, 0x46, 0x46], 0);
  b.set([0x57, 0x45, 0x42, 0x50], 8);
  b.set([0x56, 0x50, 0x38, 0x58], 12); // "VP8X"
  const wm = w - 1;
  const hm = h - 1;
  b.set([wm & 255, (wm >>> 8) & 255, (wm >>> 16) & 255], 24);
  b.set([hm & 255, (hm >>> 8) & 255, (hm >>> 16) & 255], 27);
  return b;
}

// One minimal GIF frame: a Graphic Control Extension, an Image Descriptor with no
// local color table, and an empty LZW image-data block.
function gifFrameBytes(w: number, h: number): number[] {
  return [
    0x21, 0xf9, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, // GCE
    0x2c, 0, 0, 0, 0, w & 255, (w >>> 8) & 255, h & 255, (h >>> 8) & 255, 0x00, // Image Descriptor
    0x02, 0x00, // LZW min code size + block terminator (empty image data)
  ];
}

/** A structurally valid GIF with `frames` image frames (no global color table). */
function animatedGif(w: number, h: number, frames: number): Uint8Array<ArrayBuffer> {
  const parts: number[] = [
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // "GIF89a"
    w & 255, (w >>> 8) & 255, h & 255, (h >>> 8) & 255, 0x00, 0x00, 0x00, // logical screen descriptor, packed=0
  ];
  for (let i = 0; i < frames; i++) parts.push(...gifFrameBytes(w, h));
  parts.push(0x3b); // trailer
  return new Uint8Array(parts) as Uint8Array<ArrayBuffer>;
}

/** An animated WebP: VP8X (ANIM flag set) + ANIM chunk + `frames` ANMF chunks. */
function animatedWebp(w: number, h: number, frames: number): Uint8Array<ArrayBuffer> {
  const wm = w - 1;
  const hm = h - 1;
  const chunks: number[] = [
    0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0, // "VP8X", size 10
    0x02, 0, 0, 0, wm & 255, (wm >>> 8) & 255, (wm >>> 16) & 255, hm & 255, (hm >>> 8) & 255, (hm >>> 16) & 255, // flags(ANIM) + canvas
    0x41, 0x4e, 0x49, 0x4d, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0, // "ANIM", size 6
  ];
  for (let i = 0; i < frames; i++) {
    chunks.push(0x41, 0x4e, 0x4d, 0x46, 16, 0, 0, 0); // "ANMF", size 16
    for (let k = 0; k < 16; k++) chunks.push(0);
  }
  const body = [0x57, 0x45, 0x42, 0x50, ...chunks]; // "WEBP" + chunks
  const size = body.length;
  return new Uint8Array([
    0x52, 0x49, 0x46, 0x46, size & 255, (size >>> 8) & 255, (size >>> 16) & 255, (size >>> 24) & 255,
    ...body,
  ]) as Uint8Array<ArrayBuffer>;
}

/** Pad a header to `bytes` total (trailing zeros are never parsed). */
function padTo(src: Uint8Array<ArrayBuffer>, bytes: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(bytes) as Uint8Array<ArrayBuffer>;
  b.set(src, 0);
  return b;
}

describe("readImageDimensions", () => {
  it("reads every supported format", () => {
    expect(readImageDimensions(png(728, 90))).toEqual({ width: 728, height: 90 });
    expect(readImageDimensions(gif(300, 250))).toEqual({ width: 300, height: 250 });
    expect(readImageDimensions(jpeg(728, 90))).toEqual({ width: 728, height: 90 });
    expect(readImageDimensions(webpVp8(728, 90))).toEqual({ width: 728, height: 90 });
    expect(readImageDimensions(webpVp8l(728, 90))).toEqual({ width: 728, height: 90 });
    expect(readImageDimensions(webpVp8x(300, 250))).toEqual({ width: 300, height: 250 });
  });

  it("returns null on truncated or unknown buffers", () => {
    expect(readImageDimensions(png(728, 90).slice(0, 18))).toBeNull(); // cut mid-size
    expect(readImageDimensions(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))).toBeNull();
    expect(readImageDimensions(new Uint8Array(0))).toBeNull();
  });

  it("does not loop on a malicious JPEG marker chain", () => {
    // SOI then a long run of non-SOF segments claiming length 2 (no payload); the
    // 64-iteration cap must make it give up and return null, not hang.
    const parts: number[] = [0xff, 0xd8];
    for (let k = 0; k < 200; k++) parts.push(0xff, 0xe0, 0x00, 0x02);
    expect(readImageDimensions(new Uint8Array(parts))).toBeNull();
  });
});

describe("validateImageForSize", () => {
  it("accepts an exact-size image", () => {
    const r = validateImageForSize(png(728, 90), 728, 90);
    expect("error" in r).toBe(false);
  });

  it("rejects a wrong-size image and names both sizes", () => {
    const r = validateImageForSize(png(1000, 300), 728, 90);
    expect("error" in r && r.error).toContain("1000x300");
    expect("error" in r && r.error).toContain("728x90");
  });

  it("rejects an unparseable header", () => {
    const bogus = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]); // PNG magic, too short
    const r = validateImageForSize(bogus, 728, 90);
    expect("error" in r && r.error).toMatch(/could not read/i);
  });

  it("delegates the over-cap and non-image rejects to validateImage", () => {
    const big = png(728, 90);
    const oversized = new Uint8Array(600 * 1024) as Uint8Array<ArrayBuffer>;
    oversized.set(big, 0);
    expect("error" in validateImageForSize(oversized, 728, 90)).toBe(true); // over 512 KB
    const notImage = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) as Uint8Array<ArrayBuffer>;
    expect("error" in validateImageForSize(notImage, 728, 90)).toBe(true);
  });
});

describe("isAnimatedImage", () => {
  it("detects a multi-frame GIF and an animated WebP", () => {
    expect(isAnimatedImage(animatedGif(300, 250, 2))).toBe(true);
    expect(isAnimatedImage(animatedWebp(300, 250, 3))).toBe(true);
  });

  it("treats a single-frame GIF and every static format as not animated", () => {
    expect(isAnimatedImage(animatedGif(300, 250, 1))).toBe(false);
    expect(isAnimatedImage(png(728, 90))).toBe(false);
    expect(isAnimatedImage(jpeg(728, 90))).toBe(false);
    expect(isAnimatedImage(webpVp8(728, 90))).toBe(false);
    expect(isAnimatedImage(webpVp8l(728, 90))).toBe(false);
    expect(isAnimatedImage(webpVp8x(300, 250))).toBe(false); // VP8X without the ANIM flag
  });

  it("does not classify a truncated GIF as animated", () => {
    const t = animatedGif(300, 250, 3).slice(0, 20) as Uint8Array<ArrayBuffer>; // no trailer
    expect(isAnimatedImage(t)).toBe(false);
  });
});

describe("countAnimatedFrames", () => {
  it("counts GIF frames and WebP ANMF chunks", () => {
    expect(countAnimatedFrames(animatedGif(300, 250, 4))).toBe(4);
    expect(countAnimatedFrames(animatedWebp(300, 250, 3))).toBe(3);
  });

  it("returns -1 for a truncated animated container (fail closed)", () => {
    const w = animatedWebp(300, 250, 3);
    const truncated = w.slice(0, w.length - 2) as Uint8Array<ArrayBuffer>; // cut into the last chunk
    expect(countAnimatedFrames(truncated)).toBe(-1);
  });
});

describe("validateImageForSize (animated)", () => {
  it("accepts an exact-size animated GIF within every cap", () => {
    expect("error" in validateImageForSize(animatedGif(300, 250, 2), 300, 250)).toBe(false);
  });

  it("allows an 800 KB animated GIF but rejects an 800 KB static image", () => {
    const anim = padTo(animatedGif(300, 250, 2), 800 * 1024);
    expect("error" in validateImageForSize(anim, 300, 250)).toBe(false); // 1 MB animated cap
    const stat = padTo(png(300, 250), 800 * 1024);
    expect("error" in validateImageForSize(stat, 300, 250)).toBe(true); // 512 KB static cap
  });

  it("rejects an animation with too many frames", () => {
    const r = validateImageForSize(animatedGif(300, 250, 80), 300, 250);
    expect("error" in r && r.error).toMatch(/frames/i);
  });

  it("rejects an animation over the total-pixel budget", () => {
    const r = validateImageForSize(animatedGif(3000, 3000, 3), 3000, 3000); // 27M > 20M pixels
    expect("error" in r && r.error).toMatch(/too heavy/i);
  });

  it("rejects a wrong-size animated GIF", () => {
    const r = validateImageForSize(animatedGif(300, 250, 2), 728, 90);
    expect("error" in r && r.error).toContain("300x250");
  });
});
