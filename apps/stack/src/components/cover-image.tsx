"use client";

import { useState } from "react";
import { Emoji } from "@/components/emoji";

/**
 * A cover/logo image that degrades to a placeholder when the URL is dead (e.g. an
 * expired Discord CDN link) instead of rendering a broken/blank box.
 *
 * For volume uploads (/uploads/...), `width` requests a server-resized WebP
 * variant (with a 2x retina srcSet) instead of the multi-megabyte original;
 * external URLs are left untouched. Images lazy-load unless `eager` (use eager
 * for above-the-fold heroes only).
 */
export function CoverImage({
  src,
  alt = "",
  style,
  className,
  fallbackClassName = "w-full h-full flex items-center justify-center text-5xl opacity-30",
  fallback = "🍄",
  width,
  eager = false,
}: {
  src: string;
  alt?: string;
  style?: React.CSSProperties;
  className?: string;
  fallbackClassName?: string;
  fallback?: string;
  /** Target CSS width for sized variants: 320, 640, 960, or 1280. */
  width?: 320 | 640 | 960 | 1280;
  eager?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div className={fallbackClassName} aria-hidden>
        <Emoji e={fallback} />
      </div>
    );
  }

  const isUpload = src.startsWith("/uploads/");
  const sized = width && isUpload ? `${src}?w=${width}` : src;
  const retina = width && isUpload ? `${src}?w=${width * 2}` : null;

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={sized}
      srcSet={retina ? `${sized} 1x, ${retina} 2x` : undefined}
      alt={alt}
      style={style}
      className={className}
      loading={eager ? undefined : "lazy"}
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}
