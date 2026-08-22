import { ImageResponse } from "next/og";
import { prisma } from "@/lib/db";
import { isPublicationPubliclyServable } from "@/lib/moderation";

// A branded card for publication link previews (Discord/Twitter).
export const runtime = "nodejs";
export const alt = "A publication on Gnomestack";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image({ params }: { params: Promise<{ pub: string }> }) {
  const { pub: pubSlug } = await params;
  const found = await prisma.publication.findUnique({
    where: { slug: pubSlug },
    select: { title: true, description: true, category: true, subscriberCount: true, status: true, owner: { select: { moderation: true } } },
  });
  // Suspended / banned / not-yet-approved publications (or a moderated owner) don't
  // get share cards (matches the page's gate).
  const pub = found && isPublicationPubliclyServable(found.status, found.owner.moderation) ? found : null;
  const title = (pub?.title ?? "Gnomestack").slice(0, 80);
  const description = (pub?.description ?? "").slice(0, 150);
  const category = pub?.category ?? "Publication";

  return new ImageResponse(
    (
      <div
        style={{
          height: "100%",
          width: "100%",
          display: "flex",
          flexDirection: "column",
          background: "#f6f1e7",
          padding: "72px",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", fontSize: 30, fontWeight: 700, color: "#9a3412", textTransform: "uppercase", letterSpacing: "0.06em" }}>
          {category}
        </div>
        <div style={{ display: "flex", flexDirection: "column", flexGrow: 1, justifyContent: "center", gap: 20 }}>
          <div style={{ display: "flex", fontSize: 68, fontWeight: 800, color: "#1c1917", lineHeight: 1.08, letterSpacing: "-0.02em" }}>
            {title}
          </div>
          {description && (
            <div style={{ display: "flex", fontSize: 32, color: "#57534e", lineHeight: 1.3 }}>{description}</div>
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 28, color: "#78716c" }}>
          <div style={{ display: "flex" }}>Subscribe on Gnomestack</div>
          <div style={{ display: "flex", fontWeight: 700, color: "#9a3412" }}>gnomestack.com</div>
        </div>
      </div>
    ),
    { ...size },
  );
}
