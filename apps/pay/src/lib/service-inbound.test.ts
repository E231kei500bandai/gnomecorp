import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { authenticateInboundSite } from "./service-inbound";

function req(auth?: string): Request {
  const h = new Headers();
  if (auth) h.set("authorization", auth);
  return new Request("http://localhost/api/sites/link", { headers: h });
}

describe("authenticateInboundSite", () => {
  const ORIGINAL = { ...process.env };

  beforeEach(() => {
    for (const k of Object.keys(process.env)) {
      if (k.endsWith("_SERVICE_TOKEN") || k.endsWith("_BASE_URL")) delete process.env[k];
    }
  });
  afterEach(() => {
    process.env = { ...ORIGINAL };
  });

  it("returns null when no sites are configured", () => {
    expect(authenticateInboundSite(req("Bearer anything"))).toBeNull();
  });

  it("identifies the calling site by its token", () => {
    process.env.FUNDME_BASE_URL = "http://x";
    process.env.FUNDME_SERVICE_TOKEN = "fundme-secret-123";
    process.env.STACK_BASE_URL = "http://y";
    process.env.STACK_SERVICE_TOKEN = "stack-secret-456";
    expect(authenticateInboundSite(req("Bearer fundme-secret-123"))).toBe("FUNDME");
    expect(authenticateInboundSite(req("Bearer stack-secret-456"))).toBe("STACK");
  });

  it("rejects a wrong or missing token", () => {
    process.env.FUNDME_BASE_URL = "http://x";
    process.env.FUNDME_SERVICE_TOKEN = "fundme-secret-123";
    expect(authenticateInboundSite(req("Bearer nope"))).toBeNull();
    expect(authenticateInboundSite(req())).toBeNull();
    expect(authenticateInboundSite(req("fundme-secret-123"))).toBeNull(); // no Bearer prefix
  });
});
