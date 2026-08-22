import { NextResponse } from "next/server";
import { checkGnomePayService } from "@/lib/gnomepay-service";
import { buildAnalyticsPayload } from "@/lib/gnomepay-analytics";

export const dynamic = "force-dynamic";

/**
 * Read-only day-bucketed analytics for the GnomeWhisper dashboard.
 *
 * Additive and OFF by default: 404 until GNOMEPAY_EXPORT_ENABLED=true, same
 * gate as the export route. Service-authed via the shared bearer. Never mutates.
 *
 *   GET /api/gnomepay/analytics?from=YYYY-MM-DD&to=YYYY-MM-DD   (inclusive days)
 *   -> { site, from, to, balancesByType, inFlight, days: [...] }
 */

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_WINDOW_DAYS = 400;
const DAY_MS = 24 * 60 * 60 * 1000;

function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function GET(req: Request) {
  const gate = checkGnomePayService(req);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }

  const url = new URL(req.url);
  const to = url.searchParams.get("to") ?? utcToday();
  const from = url.searchParams.get("from") ?? new Date(Date.parse(`${to}T00:00:00Z`) - 29 * DAY_MS).toISOString().slice(0, 10);
  if (!DAY_RE.test(from) || !DAY_RE.test(to)) {
    return NextResponse.json({ error: "BAD_RANGE" }, { status: 400 });
  }
  const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS;
  if (!Number.isFinite(span) || span < 0 || span >= MAX_WINDOW_DAYS) {
    return NextResponse.json({ error: "BAD_RANGE" }, { status: 400 });
  }

  const payload = await buildAnalyticsPayload(from, to);
  return NextResponse.json(payload);
}
