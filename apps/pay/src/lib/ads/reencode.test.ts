import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { reencodeAnimatedToSlot, ReencodeError } from "./reencode";
import { countAnimatedFrames, isAnimatedImage, readImageDimensions, validateImageForSize } from "./creative";
import { MAX_ANIMATED_INPUT_BYTES } from "./constants";

async function animatedGif(w: number, h: number, frames: number): Promise<Uint8Array<ArrayBuffer>> {
  const pngs: Buffer[] = [];
  for (let i = 0; i < frames; i++) {
    const c = [[220, 40, 40], [40, 200, 80], [50, 90, 230]][i % 3];
    pngs.push(await sharp({ create: { width: w, height: h, channels: 3, background: { r: c[0], g: c[1], b: c[2] } } }).png().toBuffer());
  }
  const gif = await sharp(pngs, { join: { animated: true } }).gif().toBuffer();
  return new Uint8Array(gif) as Uint8Array<ArrayBuffer>;
}

describe("reencodeAnimatedToSlot", () => {
  it("scales an off-size animated GIF to the exact slot, keeping the animation", async () => {
    const src = await animatedGif(500, 400, 3); // wrong size + wrong aspect
    for (const [w, h] of [[300, 250], [728, 90]] as const) {
      const out = await reencodeAnimatedToSlot(src, "image/gif", w, h);
      const b = out.bytes;
      expect(readImageDimensions(b)).toEqual({ width: w, height: h });
      expect(isAnimatedImage(b)).toBe(true);
      expect(countAnimatedFrames(b)).toBe(3);
      expect("error" in validateImageForSize(b, w, h)).toBe(false); // passes the authoritative gate
    }
  });

  it("rejects a non-animated input", async () => {
    const still = new Uint8Array(await sharp({ create: { width: 300, height: 250, channels: 3, background: { r: 10, g: 20, b: 30 } } }).gif().toBuffer()) as Uint8Array<ArrayBuffer>;
    await expect(reencodeAnimatedToSlot(still, "image/gif", 300, 250)).rejects.toBeInstanceOf(ReencodeError);
  });

  it("rejects an input over the pre-decode byte cap without decoding it", async () => {
    const huge = new Uint8Array(MAX_ANIMATED_INPUT_BYTES + 1);
    huge.set([0x47, 0x49, 0x46, 0x38]); // GIF magic, but never decoded
    await expect(reencodeAnimatedToSlot(huge, "image/gif", 300, 250)).rejects.toBeInstanceOf(ReencodeError);
  });

  it("rejects an animation with too many frames from metadata", async () => {
    const many = await animatedGif(8, 8, 62); // > MAX_ANIMATED_FRAMES (60)
    await expect(reencodeAnimatedToSlot(many, "image/gif", 300, 250)).rejects.toBeInstanceOf(ReencodeError);
  });

  it("refuses a non-animatable mime", async () => {
    const src = await animatedGif(300, 250, 2);
    await expect(reencodeAnimatedToSlot(src, "image/png", 300, 250)).rejects.toBeInstanceOf(ReencodeError);
  });

  it("honors each crop position and keeps the animation at the exact slot size", async () => {
    const src = await animatedGif(600, 200, 3); // wide source, cover-cropped horizontally
    for (const pos of ["left top", "right bottom", "top", "left", "centre"]) {
      const out = await reencodeAnimatedToSlot(src, "image/gif", 300, 250, pos);
      expect(readImageDimensions(out.bytes)).toEqual({ width: 300, height: 250 });
      expect(isAnimatedImage(out.bytes)).toBe(true);
      expect(countAnimatedFrames(out.bytes)).toBe(3);
    }
  });

  it("falls back to centre for an unknown position", async () => {
    const src = await animatedGif(600, 200, 2);
    const out = await reencodeAnimatedToSlot(src, "image/gif", 300, 250, "bogus");
    expect(readImageDimensions(out.bytes)).toEqual({ width: 300, height: 250 });
    expect(isAnimatedImage(out.bytes)).toBe(true);
  });

  it("serializes concurrent resizes and turns an overloaded queue away", async () => {
    const src = await animatedGif(400, 300, 2);
    // One runs, MAX_REENCODE_QUEUE (4) wait, the rest are rejected as busy.
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => reencodeAnimatedToSlot(src, "image/gif", 300, 250)));
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    const fulfilled = results.filter((r): r is PromiseFulfilledResult<{ bytes: Uint8Array<ArrayBuffer>; mime: string }> => r.status === "fulfilled");
    expect(rejected.length).toBeGreaterThanOrEqual(1);
    expect(rejected.every((r) => r.reason instanceof ReencodeError)).toBe(true);
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    for (const f of fulfilled) expect(readImageDimensions(f.value.bytes)).toEqual({ width: 300, height: 250 });
  });
});
