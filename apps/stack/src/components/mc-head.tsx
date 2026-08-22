import { clsx } from "clsx";

/**
 * Renders a Minecraft player's head from their UUID via mc-heads.net.
 * Unknown/missing UUIDs fall back to the default Steve head server-side.
 * Plain <img> (not next/image) so we need no remote-image config.
 */
export function McHead({
  uuid,
  name,
  size = 32,
  className,
}: {
  uuid?: string | null;
  name?: string | null;
  size?: number;
  className?: string;
}) {
  const id = uuid && uuid.length > 0 ? uuid : "MHF_Steve";
  const src = `https://mc-heads.net/avatar/${encodeURIComponent(id)}/${size}`;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      width={size}
      height={size}
      alt={name ?? "player"}
      title={name ?? undefined}
      className={clsx("gf-inset shrink-0", className)}
      style={{ imageRendering: "pixelated" }}
    />
  );
}
