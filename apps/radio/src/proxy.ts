import { NextResponse, type NextRequest } from "next/server";

/**
 * Forward the request's path and query to server code as `x-pathname`. Server
 * components and actions cannot read the URL directly, and requireUser needs it to
 * build a return URL for /signin so signing in never drops a listener off the page
 * they were on. (Next 16 name for what used to be middleware.ts.)
 */
export function proxy(req: NextRequest) {
  const headers = new Headers(req.headers);
  headers.set("x-pathname", req.nextUrl.pathname + req.nextUrl.search);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  // Pages only. Excluding api/ is load-bearing here rather than merely tidy: the
  // resumable upload endpoint lives under /api, and a route that passes through the
  // proxy has its request body silently truncated at 10 MB, which would land as
  // corrupted masters rather than as an error.
  matcher: ["/((?!_next/|api/|favicon\\.ico|robots\\.txt|sitemap\\.xml).*)"],
};
