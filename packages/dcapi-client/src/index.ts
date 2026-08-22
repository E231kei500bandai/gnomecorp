/**
 * @gnomecorp/dcapi-client - the DemocracyCraft Treasury API request machinery,
 * shared across the estate. Zero Prisma.
 *
 * Each app builds its OWN typed method set on top of `createRequest(config)` and
 * injects its own base URL + BUSINESS token (custody stays per-site). The config
 * getters are lazy so the token is read per-request, never at module load (a
 * build must not need the prod secret). An optional per-call `token` override lets
 * a caller act as a different firm (e.g. GnomeBeacon for ad money).
 *
 * Behaviours (from live probing of the DemocracyCraft Treasury API):
 *  - Auth: `Authorization: Bearer <business jwt>`. Money is sent as decimal strings.
 *  - Transfers accept an `Idempotency-Key` (same key+body -> cached response;
 *    different body -> 409 IDEMPOTENCY_CONFLICT).
 *  - Errors are a flat `{ error, message }` envelope with a stable code.
 *  - Rate-limit headers (`X-RateLimit-*`, `Retry-After`) on every response.
 */

export class DcapiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = "DcapiError";
  }

  /**
   * True when retrying the exact same request might succeed. status 0 = network
   * failure: the request may or may not have reached the Treasury (a transfer
   * might have landed), so it is AMBIGUOUS and must be reconciled with the same
   * idempotency key - never treated as a clean failure that would refund a payout
   * we may already have sent. Load-bearing for the reserve-then-send outbox.
   */
  get isTransient(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export interface DcapiResult<T> {
  data: T;
  rateLimit: { limit?: number; remaining?: number };
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH";
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  idempotencyKey?: string;
  /** Max retries for transient failures (429/5xx/network). Default 2. */
  retries?: number;
  /** Override the default BUSINESS token (e.g. operate as another firm). */
  token?: string;
}

export interface DcapiRequestConfig {
  /** Treasury base URL. Lazy so env is read per-request, not at module load. */
  baseUrl: () => string;
  /** Default BUSINESS token. Lazy. Overridable per-call via RequestOptions.token. */
  token: () => string;
  /**
   * Per-attempt fetch timeout in ms (default 20s). A hung Treasury connection must
   * never stall a consumer forever; an abort surfaces through the normal transient
   * path (retries, then DcapiError(0, NETWORK_ERROR)) so outbox callers reconcile.
   */
  timeoutMs?: number;
}

export type DcapiRequest = <T>(path: string, opts?: RequestOptions) => Promise<DcapiResult<T>>;

/** Build a `request()` bound to one site's base URL + token. */
export function createRequest(config: DcapiRequestConfig): DcapiRequest {
  return async function request<T>(path: string, opts: RequestOptions = {}): Promise<DcapiResult<T>> {
    const { method = "GET", query, body, idempotencyKey, retries = 2, token } = opts;
    const url = new URL(config.baseUrl() + path);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined) url.searchParams.set(k, String(v));
      }
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${token || config.token()}`,
      Accept: "application/json",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

    let attempt = 0;
    for (;;) {
      let res: Response;
      try {
        res = await fetch(url, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          cache: "no-store",
          signal: AbortSignal.timeout(config.timeoutMs ?? 20_000),
        });
      } catch (networkErr) {
        // Network failure - retry transparently a few times, then surface as a
        // transient DcapiError(0) so the caller reconciles rather than refunds.
        if (attempt < retries) {
          await backoff(attempt++);
          continue;
        }
        throw new DcapiError(0, "NETWORK_ERROR", String(networkErr));
      }

      const rateLimit = {
        limit: numHeader(res, "x-ratelimit-limit"),
        remaining: numHeader(res, "x-ratelimit-remaining"),
      };

      const text = await res.text();
      const parsed = text ? safeJson(text) : null;

      if (res.ok) {
        return { data: parsed as T, rateLimit };
      }

      const errBody = (parsed ?? {}) as { error?: string; message?: string };
      const code = errBody.error ?? `HTTP_${res.status}`;
      const message = errBody.message ?? res.statusText;
      const retryAfter = numHeader(res, "retry-after");
      const err = new DcapiError(res.status, code, message, retryAfter);

      if (err.isTransient && attempt < retries) {
        await backoff(attempt++, retryAfter);
        continue;
      }
      throw err;
    }
  };
}

function numHeader(res: Response, name: string): number | undefined {
  const v = res.headers.get(name);
  if (v === null) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return { _raw: text };
  }
}

function backoff(attempt: number, retryAfterSec?: number): Promise<void> {
  const ms = retryAfterSec ? retryAfterSec * 1000 : Math.min(2000, 200 * 2 ** attempt);
  return new Promise((r) => setTimeout(r, ms));
}
