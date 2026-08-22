import { NextResponse, type NextRequest } from "next/server";

/**
 * Forward the request's path+query to server code as `x-pathname`. Server components
 * and actions can't read the URL directly, and requireUser needs it to build a return
 * URL for /signin so signing in never drops the user off their intended page.
 * (Next 16 name for what used to be middleware.ts.)
 */
export function proxy(req: NextRequest) {
  const headers = new Headers(req.headers);
  headers.set("x-pathname", req.nextUrl.pathname + req.nextUrl.search);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  // Pages only; static assets and API/route-handlers don't need the return path.
  matcher: ["/((?!_next/|api/|favicon\\.ico|robots\\.txt|sitemap\\.xml).*)"],
};
