import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { partyCsvLines } from "@/lib/whisper/parties";
import { getInception, resolveWindow } from "@/lib/whisper/window";

/**
 * Counterparty CSV honouring the viewer's search, threshold and sort. Uncapped.
 *
 * The gate is written by hand against "whisper" rather than copied from another
 * export, because the one line that must change is the one line that still
 * typechecks if it does not: "audit" is a valid area that every ADMIN holds, while
 * whisper is SUPER_ADMIN only. 403, never a redirect, which a route handler serves
 * as a 307 and which would save homepage HTML under a .csv name.
 */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user || !can(user.role, "whisper", "read")) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  const sp = new URL(req.url).searchParams;
  const inception = await getInception();
  const w = resolveWindow(sp.get("period") ?? undefined, inception);

  const lines = await partyCsvLines(w, {
    q: sp.get("q") ?? undefined,
    sort: sp.get("sort") ?? undefined,
    dir: sp.get("dir") ?? undefined,
    minAbs: sp.get("minAbs") ?? undefined,
  });

  const stamp = new Date().toISOString().slice(0, 10);
  return new NextResponse(lines.join(""), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="gnomewhisper-counterparties-${stamp}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
