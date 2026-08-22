import type { CSSProperties } from "react";
import { Emoji } from "@/components/emoji";

/**
 * Full-screen lockout shown to non-admins when the site is shut down. Purely
 * presentational (no server imports) so it can render both server-side in the
 * layout and inside the admin live-preview. The custom background colour fills
 * the viewport; the message sits in a dark translucent card so the text stays
 * readable on any chosen colour.
 */
export function MaintenanceScreen({
  headline,
  message,
  bgColor,
  preview = false,
}: {
  headline: string;
  message: string;
  bgColor: string;
  preview?: boolean;
}) {
  const outer: CSSProperties = {
    backgroundColor: bgColor,
    minHeight: preview ? 360 : "100vh",
  };
  const card: CSSProperties = {
    background: "rgba(8, 10, 14, 0.62)",
    borderColor: "rgba(255, 255, 255, 0.14)",
    backdropFilter: "blur(8px)",
    color: "#ffffff",
  };
  return (
    <div style={outer} className="flex w-full items-center justify-center p-6">
      <div className="w-full max-w-lg rounded-2xl border px-7 py-9 text-center shadow-2xl" style={card}>
        <div className="mb-3 text-4xl" aria-hidden>
          <Emoji e="🔧" />
        </div>
        <h1 className="text-2xl font-bold tracking-tight">{headline}</h1>
        <p
          className="mt-3 whitespace-pre-wrap text-[0.95rem] leading-relaxed"
          style={{ color: "rgba(255, 255, 255, 0.82)" }}
        >
          {message}
        </p>
        {!preview && (
          <a
            href="/admin"
            className="mt-7 inline-block text-xs underline-offset-4 hover:underline"
            style={{ color: "rgba(255, 255, 255, 0.5)" }}
          >
            Staff sign-in
          </a>
        )}
      </div>
    </div>
  );
}
