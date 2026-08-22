import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { NextConfig } from "next";

/**
 * A unique-per-build deployment id for Next's version-skew protection (see
 * `deploymentId` below). It MUST be identical in the client bundle (baked at
 * build) and on the server (read at runtime); prefer an injected id, else
 * generate one ONCE at build and persist it in a gitignored file that ships in
 * the image. Any failure falls back to `undefined` (skew protection off), never
 * to an inconsistent value. Same pattern as apps/stack and apps/fundme.
 */
function resolveDeploymentId(): string | undefined {
  if (process.env.RAILWAY_GIT_COMMIT_SHA) return process.env.RAILWAY_GIT_COMMIT_SHA;
  if (process.env.NEXT_DEPLOYMENT_ID) return process.env.NEXT_DEPLOYMENT_ID;
  try {
    const file = ".deployment-id"; // gitignored; created at build, read at build + runtime
    if (!existsSync(file)) writeFileSync(file, `b${Date.now()}`);
    return readFileSync(file, "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

const DEPLOYMENT_ID = resolveDeploymentId();

const nextConfig: NextConfig = {
  // Shared workspace packages ship as raw TS; Next must transpile them.
  transpilePackages: ["@gnomecorp/money", "@gnomecorp/dcapi-client", "@gnomecorp/payments-core"],
  // sharp is a native module (used server-side to resize animated ad creatives); keep
  // it external so its prebuilt .node binary is loaded at runtime, not bundled/traced.
  serverExternalPackages: ["sharp"],
  // Stale-client deploy-skew protection: a stale tab's navigation or Server Function
  // call after a deploy forces a full reload onto the current build instead of
  // running old code (the failure mode behind stack's 2026-06-30 sign-in incident).
  deploymentId: DEPLOYMENT_ID,
  // Inline the build id into both bundles so server-vs-client build skew is
  // surfaceable; uses the same per-build id so it works on CLI deploys too.
  env: {
    NEXT_PUBLIC_BUILD_ID: DEPLOYMENT_ID ?? "dev",
  },
};

export default nextConfig;
