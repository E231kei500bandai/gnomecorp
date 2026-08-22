import "@/lib/server-guard";
import { timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";

/**
 * Service-to-service auth for the GnomePay coordinator's read-only ops endpoints.
 *
 * Two gates: a master flag (default OFF -> 404, so the endpoint is inert and
 * deploying it changes nothing for users) plus a shared bearer secret. Used only
 * from plain Route Handlers (never a Server Action), to avoid deploy-skew.
 */
export type ServiceAuth = { ok: true } | { ok: false; status: number; error: string };

export function checkGnomePayService(req: Request): ServiceAuth {
  // Flag OFF: behave as if the endpoint does not exist.
  if (!env.gnomepayExportEnabled()) {
    return { ok: false, status: 404, error: "NOT_FOUND" };
  }
  const expected = env.gnomepayServiceToken();
  if (!expected) {
    return { ok: false, status: 503, error: "GNOMEPAY_NOT_CONFIGURED" };
  }
  const header = req.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  const presented = match?.[1]?.trim() ?? "";
  if (!safeEqual(presented, expected)) {
    return { ok: false, status: 401, error: "UNAUTHORIZED" };
  }
  return { ok: true };
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
