import { describe, it, expect, vi, afterEach } from "vitest";
import { DcapiError, createRequest } from "./index";

/** Minimal Response stub. */
function res(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: `S${status}`,
    headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
    text: async () => (body == null ? "" : JSON.stringify(body)),
  } as unknown as Response;
}

const request = createRequest({ baseUrl: () => "https://api.example/economy", token: () => "TOK" });

afterEach(() => vi.restoreAllMocks());

describe("DcapiError.isTransient (load-bearing for the outbox)", () => {
  it("is transient for network(0), 429, and any 5xx", () => {
    for (const s of [0, 429, 500, 502, 503, 599]) {
      expect(new DcapiError(s, "X", "m").isTransient).toBe(true);
    }
  });
  it("is terminal for 4xx (never reconciled-forever, never refunded-on-ambiguity)", () => {
    for (const s of [400, 401, 403, 404, 409, 422]) {
      expect(new DcapiError(s, "X", "m").isTransient).toBe(false);
    }
  });
});

describe("createRequest", () => {
  it("returns data + rate-limit headers on 200", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => res(200, { ok: 1 }, { "x-ratelimit-limit": "120", "x-ratelimit-remaining": "119" })),
    );
    const r = await request<{ ok: number }>("/x");
    expect(r.data).toEqual({ ok: 1 });
    expect(r.rateLimit).toEqual({ limit: 120, remaining: 119 });
  });

  it("maps a 4xx {error,message} envelope and does NOT retry", async () => {
    const fetchMock = vi.fn(async () => res(400, { error: "INVALID_AMOUNT", message: "bad" }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(request("/x", { retries: 0 })).rejects.toMatchObject({ status: 400, code: "INVALID_AMOUNT" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("wraps a network failure as a transient DcapiError(0, NETWORK_ERROR)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("ECONNRESET");
      }),
    );
    const err = (await request("/x", { retries: 0 }).catch((e) => e)) as DcapiError;
    expect(err).toBeInstanceOf(DcapiError);
    expect(err.status).toBe(0);
    expect(err.code).toBe("NETWORK_ERROR");
    expect(err.isTransient).toBe(true);
  });

  it("aborts a hung request after timeoutMs and surfaces it as a transient network error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: unknown, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
          }),
      ),
    );
    const fast = createRequest({ baseUrl: () => "https://api.example", token: () => "T", timeoutMs: 20 });
    const err = (await fast("/hang", { retries: 0 }).catch((e) => e)) as DcapiError;
    expect(err).toBeInstanceOf(DcapiError);
    expect(err.status).toBe(0);
    expect(err.code).toBe("NETWORK_ERROR");
    expect(err.isTransient).toBe(true);
  });

  it("uses the config token by default and the per-call override when given", async () => {
    const fetchMock = vi.fn(async () => res(200, {}));
    vi.stubGlobal("fetch", fetchMock);
    await request("/x");
    await request("/x", { method: "POST", body: { a: 1 }, idempotencyKey: "K", token: "OVERRIDE" });
    const h0 = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    const h1 = (fetchMock.mock.calls[1][1] as RequestInit).headers as Record<string, string>;
    expect(h0.Authorization).toBe("Bearer TOK");
    expect(h1.Authorization).toBe("Bearer OVERRIDE");
    expect(h1["Idempotency-Key"]).toBe("K");
  });
});
