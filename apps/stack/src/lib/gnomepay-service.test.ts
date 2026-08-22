import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { checkGnomePayService } from "./gnomepay-service";

function reqWith(auth?: string): Request {
  const headers = new Headers();
  if (auth) headers.set("authorization", auth);
  return new Request("http://localhost/api/gnomepay/export", { headers });
}

describe("checkGnomePayService", () => {
  const ORIGINAL = { ...process.env };

  beforeEach(() => {
    delete process.env.GNOMEPAY_EXPORT_ENABLED;
    delete process.env.GNOMEPAY_SERVICE_TOKEN;
  });
  afterEach(() => {
    process.env = { ...ORIGINAL };
  });

  it("returns 404 (inert) when the flag is OFF, even with a token", () => {
    expect(checkGnomePayService(reqWith("Bearer anything"))).toEqual({
      ok: false,
      status: 404,
      error: "NOT_FOUND",
    });
  });

  it("returns 503 when enabled but no service secret is configured", () => {
    process.env.GNOMEPAY_EXPORT_ENABLED = "true";
    expect(checkGnomePayService(reqWith("Bearer anything"))).toMatchObject({
      ok: false,
      status: 503,
    });
  });

  it("returns 401 on a missing or wrong token", () => {
    process.env.GNOMEPAY_EXPORT_ENABLED = "true";
    process.env.GNOMEPAY_SERVICE_TOKEN = "long-random-shared-secret-value";
    expect(checkGnomePayService(reqWith())).toMatchObject({ ok: false, status: 401 });
    expect(checkGnomePayService(reqWith("Bearer nope"))).toMatchObject({ ok: false, status: 401 });
    expect(checkGnomePayService(reqWith("long-random-shared-secret-value"))).toMatchObject({
      ok: false,
      status: 401,
    }); // missing "Bearer " prefix
  });

  it("succeeds with the correct bearer token", () => {
    process.env.GNOMEPAY_EXPORT_ENABLED = "true";
    process.env.GNOMEPAY_SERVICE_TOKEN = "long-random-shared-secret-value";
    expect(checkGnomePayService(reqWith("Bearer long-random-shared-secret-value"))).toEqual({
      ok: true,
    });
  });
});
