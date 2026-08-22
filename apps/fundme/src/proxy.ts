import { NextResponse, type NextRequest } from "next/server";
import { DENIED_CRAWLERS } from "@/lib/crawlers";

/**
 * Refuses the harvest-only crawlers (policy and list: src/lib/crawlers.ts).
 * Nothing else lives here: unlike stack, no fundme code consumes an x-pathname
 * header. (Next 16 name for what used to be middleware.ts.)
 */
export function proxy(req: NextRequest) {
  if (DENIED_CRAWLERS.test(req.headers.get("user-agent") ?? "")) {
    return new NextResponse(null, { status: 403 });
  }
  return NextResponse.next();
}

export const config = {
  // Pages only, mirroring stack's matcher. robots.txt stays reachable so a denied
  // agent can read why; the uploads route repeats the refusal itself (media is
  // where the bytes are); sitemap.xml is exempted for parity should one ship.
  matcher: ["/((?!_next/|uploads/|api/|favicon\\.ico|robots\\.txt|sitemap\\.xml).*)"],
};
