import { ImageResponse } from "next/og";

// The default share card (Discord is the audience's primary medium): used for the
// homepage and any page without its own opengraph-image. Same palette as the
// publication/post cards.
export const runtime = "nodejs";
export const alt = "Gnomestack - Paid newsletters for DemocracyCraft";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image() {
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
        <div style={{ display: "flex", alignItems: "center", gap: 20, fontSize: 56, fontWeight: 800, color: "#9a3412" }}>
          <span>🍄</span>
          <span>Gnomestack</span>
        </div>
        <div
          style={{
            display: "flex",
            flexGrow: 1,
            alignItems: "center",
            fontSize: 60,
            fontWeight: 800,
            color: "#1c1917",
            lineHeight: 1.15,
            letterSpacing: "-0.02em",
            maxWidth: 980,
          }}
        >
          Paid newsletters for DemocracyCraft
        </div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 28, color: "#78716c" }}>
          <div style={{ display: "flex" }}>Read writers. Start a publication. Keep 100%.</div>
          <div style={{ display: "flex", fontWeight: 700, color: "#9a3412" }}>gnomestack.com</div>
        </div>
      </div>
    ),
    { ...size },
  );
}
