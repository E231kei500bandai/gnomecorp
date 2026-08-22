import { ImageResponse } from "next/og";
import { prisma } from "@/lib/db";
import { VISIBLE_OWNER, isModerated } from "@/lib/moderation";

// A branded card for author-profile link previews. /u/ was the one public page
// type without one, so shared writer links embedded as bare text.
export const runtime = "nodejs";
export const alt = "A writer on Gnomestack";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const found = await prisma.user.findFirst({
    where: { OR: [{ id }, { handle: id.toLowerCase() }] },
    select: {
      displayName: true,
      name: true,
      handle: true,
      moderation: true,
      minecraftLink: { select: { playerName: true } },
      _count: { select: { posts: { where: { status: "PUBLISHED", moderation: "NONE", publication: { status: "ACTIVE", owner: VISIBLE_OWNER } } } } },
    },
  });
  // A moderated writer gets no personalised share card (matches the profile gate).
  const u = found && !isModerated(found.moderation) ? found : null;
  const name = (u?.displayName?.trim() || u?.minecraftLink?.playerName || u?.name?.trim() || "A writer").slice(0, 60);
  const postCount = u?._count.posts ?? 0;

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
          Writer
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            flexGrow: 1,
            justifyContent: "center",
            gap: 12,
          }}
        >
          <div style={{ display: "flex", fontSize: 72, fontWeight: 800, color: "#1c1917", lineHeight: 1.05, letterSpacing: "-0.02em" }}>
            {name}
          </div>
          {u?.handle && <div style={{ display: "flex", fontSize: 34, color: "#78716c" }}>@{u.handle}</div>}
          {postCount > 0 && (
            <div style={{ display: "flex", fontSize: 28, color: "#78716c" }}>
              {postCount} published post{postCount === 1 ? "" : "s"}
            </div>
          )}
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
