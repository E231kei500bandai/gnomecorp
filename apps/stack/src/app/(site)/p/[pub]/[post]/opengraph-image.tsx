import { ImageResponse } from "next/og";
import { prisma } from "@/lib/db";
import { isPostPubliclyVisible, isServingStatus, isModerated } from "@/lib/moderation";

// A branded title-card for link previews (Discord/Twitter). Renders for every
// post, with or without a cover image.
export const runtime = "nodejs";
export const alt = "A post on Gnomestack";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image({ params }: { params: Promise<{ pub: string; post: string }> }) {
  const { pub: pubSlug, post: postSlug } = await params;
  const pub = await prisma.publication.findUnique({
    where: { slug: pubSlug },
    select: {
      title: true,
      status: true,
      owner: { select: { moderation: true } },
      posts: { where: { slug: postSlug }, take: 1, select: { title: true, status: true, moderation: true, author: { select: { moderation: true } } } },
    },
  });
  // Unpublished titles don't belong in share cards; nor does anything moderated
  // (post, author, or publication owner) or from a non-serving publication.
  const pubServes = !!pub && isServingStatus(pub.status) && !isModerated(pub.owner.moderation);
  const pubTitle = (pubServes ? pub!.title : null) ?? "Gnomestack";
  const row = pubServes ? pub!.posts[0] : null;
  const showTitle =
    !!row &&
    isPostPubliclyVisible({
      postStatus: row.status,
      postModeration: row.moderation,
      authorModeration: row.author.moderation,
      pubStatus: pub!.status,
      ownerModeration: pub!.owner.moderation,
    });
  const title = (showTitle ? row!.title : "A post on Gnomestack").slice(0, 110);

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
        <div style={{ display: "flex", fontSize: 32, fontWeight: 700, color: "#9a3412" }}>{pubTitle}</div>
        <div
          style={{
            display: "flex",
            flexGrow: 1,
            alignItems: "center",
            fontSize: 64,
            fontWeight: 800,
            color: "#1c1917",
            lineHeight: 1.1,
            letterSpacing: "-0.02em",
          }}
        >
          {title}
        </div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 28, color: "#78716c" }}>
          <div style={{ display: "flex" }}>Read on Gnomestack</div>
          <div style={{ display: "flex", fontWeight: 700, color: "#9a3412" }}>gnomestack.com</div>
        </div>
      </div>
    ),
    { ...size },
  );
}
