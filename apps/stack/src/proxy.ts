import { NextResponse, type NextRequest } from "next/server";
import { DENIED_CRAWLERS } from "@/lib/crawlers";

/**
 * Forward the request's path+query to server code as `x-pathname`. Server
 * components and actions can't see the URL directly, and requireUser needs it
 * to build a return URL for /signin so sign-in never loses the reader's place.
 * (Next 16 name for what used to be middleware.ts.)
 *
 * Also refuses the harvest-only crawlers (policy and list: src/lib/crawlers.ts).
 * The matcher exempts uploads/, so the uploads route repeats the refusal itself:
 * denied agents replay known media URLs long after page HTML starts 403ing, and
 * media is where the bytes are.
 */
export function proxy(req: NextRequest) {
  if (DENIED_CRAWLERS.test(req.headers.get("user-agent") ?? "")) {
    return new NextResponse(null, { status: 403 });
  }
  const headers = new Headers(req.headers);
  headers.set("x-pathname", req.nextUrl.pathname + req.nextUrl.search);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  // Pages only: static assets, uploads, and API routes don't need it.
  matcher: ["/((?!_next/|uploads/|api/|favicon\\.ico|robots\\.txt|sitemap\\.xml).*)"],
};
