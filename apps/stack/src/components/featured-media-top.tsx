import type { CSSProperties } from "react";

/**
 * Featured media pinned to the very top of the public site (admin-controlled).
 * Renders an uploaded image or video. Purely presentational (no server imports)
 * so it can render both server-side in the layout and inside the admin preview.
 * For video, `autoplay` forces `muted` (browsers block autoplay with sound).
 * `link` (click-through) applies to images only; a video keeps its controls.
 */
export function FeaturedMediaTop({
  url,
  type,
  alt,
  link,
  autoplay = true,
  loop = true,
  preview = false,
}: {
  url: string;
  type?: string | null;
  alt?: string | null;
  link?: string | null;
  autoplay?: boolean;
  loop?: boolean;
  preview?: boolean;
}) {
  const isVideo = (type ?? "").startsWith("video/");
  // Phones cap at 35vh so the banner stack can't eat the whole first viewport;
  // desktop keeps the original 70vh. The admin preview stays a fixed 240px.
  const mediaClass = "w-full object-contain block mx-auto max-h-[35vh] sm:max-h-[70vh]";
  const previewStyle: CSSProperties | undefined = preview
    ? { width: "100%", maxHeight: 240, objectFit: "contain", display: "block", margin: "0 auto" }
    : undefined;

  if (isVideo) {
    return (
      <div className="w-full bg-black">
        <video
          src={url}
          controls
          playsInline
          // A banner sits on every page, so a non-autoplaying one must not stream
          // itself to every visitor: "metadata" fetches the header (a small range
          // request) instead of buffering the file, and still gives the element its
          // intrinsic dimensions so the banner reserves the right space. Autoplay
          // needs the media, so it keeps the browser default.
          preload={autoplay ? undefined : "metadata"}
          autoPlay={autoplay}
          muted={autoplay}
          loop={loop}
          aria-label={alt ?? "Featured video"}
          className={preview ? undefined : mediaClass}
          style={previewStyle}
        />
      </div>
    );
  }

  const img = (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt={alt ?? "Featured"} className={preview ? undefined : mediaClass} style={previewStyle} />
  );
  return <div className="w-full bg-black">{link ? <a href={link}>{img}</a> : img}</div>;
}
