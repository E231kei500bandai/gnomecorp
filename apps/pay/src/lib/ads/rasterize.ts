import { drawRect, type BannerPos } from "./banner-lens";

/**
 * Client-only canvas rasterization for the banner editor. Decodes a source image,
 * draws the framed crop onto a canvas of EXACTLY the target size, and encodes it
 * under 512 KB preferring crispness (webp -> png -> jpeg-on-white). Every DOM access
 * is typeof-guarded so a stray server import can't crash the build. Not marked
 * "use client" because it is only ever imported by client components.
 */

const CAP = 512 * 1024;
const MAX_SOURCE_MP = 40_000_000; // reject sources beyond ~40 megapixels

export interface LoadedImage {
  bitmap: ImageBitmap | HTMLImageElement;
  width: number;
  height: number;
}

function browserOnly(): void {
  if (typeof document === "undefined") throw new Error("Editing is only available in the browser.");
}

/**
 * Decode a File (from picker/drop/paste) or a same-origin URL (edit re-crop) into
 * something drawable, with a megapixel guard. createImageBitmap is preferred (it is
 * off-main-thread and returns the FIRST frame of an animated GIF/WEBP, which is the
 * intended flatten). A same-origin /api/ads/asset URL is untainted; crossOrigin is
 * set defensively regardless.
 */
export async function loadImage(source: File | string): Promise<LoadedImage> {
  browserOnly();
  if (typeof createImageBitmap === "function" && source instanceof Blob) {
    const bitmap = await createImageBitmap(source);
    if (bitmap.width * bitmap.height > MAX_SOURCE_MP) {
      bitmap.close?.();
      throw new Error("This image is too large to edit. Resize it first, then upload.");
    }
    return { bitmap, width: bitmap.width, height: bitmap.height };
  }
  const createdUrl = typeof source === "string" ? null : URL.createObjectURL(source);
  const url = createdUrl ?? (source as string);
  try {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.src = url;
    await img.decode();
    if (img.naturalWidth * img.naturalHeight > MAX_SOURCE_MP) {
      throw new Error("This image is too large to edit. Resize it first, then upload.");
    }
    return { bitmap: img, width: img.naturalWidth, height: img.naturalHeight };
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("This image is too large")) throw e;
    throw new Error("That image could not be loaded. Try a different file.");
  } finally {
    if (createdUrl) URL.revokeObjectURL(createdUrl); // pixels are retained after decode()
  }
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality));
}

export interface RasterResult {
  file: File;
  mime: string;
  bytes: number;
}

/**
 * Draw the framed source to a target-sized canvas and encode it under 512 KB.
 * Prefers webp (small, keeps alpha), falls back to png (lossless, crisp for
 * text/graphics banners), and only reaches jpeg-on-white for heavy photographic
 * sources. Throws if nothing fits (practically unreachable at 728x90 / 300x250).
 */
export async function rasterizeToTarget(
  loaded: LoadedImage,
  tW: number,
  tH: number,
  pos: BannerPos,
  sizeKey: string,
): Promise<RasterResult> {
  browserOnly();
  const canvas = document.createElement("canvas");
  canvas.width = tW;
  canvas.height = tH;
  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) throw new Error("Could not prepare the image canvas.");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  const { dx, dy, dw, dh } = drawRect(loaded.width, loaded.height, tW, tH, pos);
  try {
    ctx.drawImage(loaded.bitmap, dx, dy, dw, dh);
  } catch {
    throw new Error("This image could not be edited here. Re-upload the file.");
  }

  let blob: Blob | null = null;
  try {
    for (const q of [0.92, 0.85, 0.78, 0.7, 0.62]) {
      const b = await toBlob(canvas, "image/webp", q);
      if (b && b.size <= CAP) {
        blob = b;
        break;
      }
    }
    if (!blob) {
      const png = await toBlob(canvas, "image/png");
      if (png && png.size <= CAP) blob = png;
    }
    if (!blob) {
      // JPEG has no alpha: composite the crop over white, then encode.
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, tW, tH);
      ctx.globalCompositeOperation = "source-over";
      for (const q of [0.9, 0.82, 0.74, 0.66, 0.58]) {
        const b = await toBlob(canvas, "image/jpeg", q);
        if (b && b.size <= CAP) {
          blob = b;
          break;
        }
      }
    }
  } catch {
    throw new Error("This image could not be edited here. Re-upload the file.");
  }
  if (!blob) throw new Error("Could not compress the banner under 512 KB. Try a simpler image.");

  const ext = blob.type === "image/webp" ? "webp" : blob.type === "image/png" ? "png" : "jpg";
  const file = new File([blob], `banner-${sizeKey}.${ext}`, { type: blob.type });
  return { file, mime: blob.type, bytes: blob.size };
}
