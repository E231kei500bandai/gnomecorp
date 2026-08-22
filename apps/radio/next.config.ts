import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { NextConfig } from "next";

/**
 * A unique-per-build deployment id for Next's version-skew protection (see
 * `deploymentId` below). It MUST be identical in the client bundle (baked at
 * build) and on the server (read at runtime); prefer an injected id, else
 * generate one ONCE at build and persist it in a gitignored file that ships in
 * the image. Any failure falls back to `undefined` (skew protection off), never
 * to an inconsistent value. Same pattern as apps/stack, apps/fundme and apps/pay.
 *
 * This matters more here than elsewhere: a radio listener holds a tab open for
 * hours, so a stale client is the normal case rather than the exception.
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
  transpilePackages: ["@gnomecorp/bucket", "@gnomecorp/audio"],
  // Stale-client deploy-skew protection: a stale tab's navigation or Server Function
  // call after a deploy forces a full reload onto the current build instead of
  // running old code.
  deploymentId: DEPLOYMENT_ID,
  env: {
    NEXT_PUBLIC_BUILD_ID: DEPLOYMENT_ID ?? "dev",
  },
};

export default nextConfig;
