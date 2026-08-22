import { NextResponse } from "next/server";
import { recordClick } from "@/lib/ads/events";

export const dynamic = "force-dynamic";

/**
 * Click tracker + redirect. Counts the click (once per decision) server-side and
 * 302s to the creative's landing URL. No JS needed on the publisher side.
 *
 *   GET /api/ads/v1/click/<decisionId>
 */
export async function GET(_req: Request, { params }: { params: Promise<{ decisionId: string }> }) {
  const { decisionId } = await params;
  const landingUrl = await recordClick(decisionId);
  if (!landingUrl) return new NextResponse("Not found", { status: 404 });

  // Only ever redirect to an http(s) destination (landing URLs are reviewed, but
  // never trust a stored value to be a safe scheme).
  let dest: URL;
  try {
    dest = new URL(landingUrl);
  } catch {
    return new NextResponse("Bad destination", { status: 400 });
  }
  if (dest.protocol !== "http:" && dest.protocol !== "https:") {
    return new NextResponse("Bad destination", { status: 400 });
  }
  return NextResponse.redirect(dest.toString(), 302);
}
