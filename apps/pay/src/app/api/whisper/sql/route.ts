import { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { resolveExploreQuery } from "@/lib/whisper/explore-query";

export const dynamic = "force-dynamic";

/**
 * The exact read-only SQL behind whatever the Explorer is currently showing, as
 * text/plain. It RUNS NOTHING: it builds the same statement the screen built and
 * inlines the literals so it can be pasted straight into psql.
 *
 * This is what makes "you no longer need a SQL console" an honest claim rather than a
 * hope. A figure a reader cannot check is a figure they have to take on trust, and
 * the whole area exists because the owner did not want to do that.
 *
 * Gated with getCurrentUser plus can(), never requireArea: requireArea fails by
 * redirect, which a route handler serves as a 307, so a denied download saves the
 * homepage HTML under the requested filename.
 */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !can(user.role, "whisper", "read")) {
    return new Response("forbidden", { status: 403 });
  }

  const sp = Object.fromEntries(req.nextUrl.searchParams.entries());
  const q = await resolveExploreQuery(sp);

  const header = [
    `-- ${q.measure.label} (${q.measure.id} v${q.measure.version}), ${q.measure.perspective} books, ${q.measure.grain} grain`,
    `-- ${q.measure.definition}`,
    `-- additive: ${q.measure.additive}`,
    `-- window: ${q.window.start.toISOString()} to ${q.window.end.toISOString()} (end exclusive)`,
    "-- read-only; this endpoint executes nothing",
    "",
  ].join("\n");

  return new Response(header + q.sql + "\n", {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
