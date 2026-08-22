"use client";

import { useEffect, useMemo, useState } from "react";

/**
 * Client half of <AdUnit>: embeds ONE fixed-size GnomePay ad iframe for the
 * current viewport (desktop 728x90 / mobile 300x250) so a page view creates a
 * single decision, not one per size. GnomePay renders the banner and fires its own
 * viewability beacon from inside the frame - this side just sizes the box, passes
 * the viewer's timezone for targeting, and collapses the reserved space if the
 * frame reports a no-fill (postMessage). The iframe is lazy so off-screen units
 * (the footer) don't decide until scrolled near.
 */

const SIZES = {
  desktop: { w: 728, h: 90, mq: "(min-width: 768px)" },
  mobile: { w: 300, h: 250, mq: "(max-width: 767.98px)" },
} as const;

type Device = keyof typeof SIZES;

export function AdUnitFrames({
  baseUrl,
  publisher,
  slot,
}: {
  baseUrl: string;
  publisher: string;
  slot: "header" | "footer";
}) {
  const origin = useMemo(() => {
    try {
      return new URL(baseUrl).origin;
    } catch {
      return baseUrl;
    }
  }, [baseUrl]);

  const [device, setDevice] = useState<Device | null>(null);
  const [tz, setTz] = useState<string>("");
  const [dead, setDead] = useState(false);

  useEffect(() => {
    try {
      setTz(Intl.DateTimeFormat().resolvedOptions().timeZone || "");
    } catch {
      /* leave empty; GnomePay falls back to IP geo */
    }
    const mq = window.matchMedia(SIZES.desktop.mq);
    const apply = () => setDevice(mq.matches ? "desktop" : "mobile");
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  // A no-fill from our ad origin collapses the slot. Only trust our own origin.
  useEffect(() => {
    function onMessage(e: MessageEvent) {
      if (e.origin !== origin) return;
      const d = e.data as { source?: string; status?: string } | null;
      if (!d || d.source !== "gnomeads") return;
      if (d.status === "nofill") setDead(true);
      if (d.status === "fill") setDead(false);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin]);

  if (!device || dead) return null;

  const { w, h } = SIZES[device];
  const src =
    `${baseUrl}/ads/unit?pub=${encodeURIComponent(publisher)}` +
    `&placement=${device}-${slot}` +
    (tz ? `&tz=${encodeURIComponent(tz)}` : "");

  return (
    <div className="flex justify-center px-4 py-3" aria-label="Sponsored">
      <iframe
        key={`${device}-${slot}`}
        src={src}
        width={w}
        height={h}
        loading="lazy"
        scrolling="no"
        title="Sponsored"
        referrerPolicy="no-referrer"
        style={{ border: 0, overflow: "hidden", display: "block", width: w, height: h, maxWidth: "100%" }}
      />
    </div>
  );
}
