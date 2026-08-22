import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { NextConfig } from "next";

/**
 * A unique-per-build deployment id for Next's version-skew protection (see
 * `deploymentId` below). It MUST be identical in the client bundle (baked at
 * build) and on the server (read at runtime): if they ever differ, every client
 * hard-reloads in a loop. So: prefer an injected id; otherwise generate one ONCE
 * at build and persist it in a gitignored file that ships in the image, so the
 * runtime reads back the exact same value. Any failure falls back to `undefined`
 * (skew protection off, the prior behavior), never to an inconsistent value.
 * Same pattern as apps/stack (added there after the 2026-06-30 sign-in incident).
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
  // Stale-client deploy-skew protection: when a browser still running an OLD build
  // makes a navigation or Server Function call after a deploy, Next sees the
  // deployment-id mismatch and forces a full reload onto the current build instead
  // of running the stale code (the failure mode behind stack's 2026-06-30 sign-in
  // incident). GitHub-triggered deploys get the commit SHA; CLI hotfix deploys fall
  // back to the per-build .deployment-id file.
  deploymentId: DEPLOYMENT_ID,
  // Inline the build id into BOTH the server and client bundles so the admin panel
  // can show server-vs-client build skew. Uses the same per-build id as deploymentId
  // so the readout is meaningful even on CLI deploys (no RAILWAY_GIT_COMMIT_SHA).
  env: {
    NEXT_PUBLIC_BUILD_ID: DEPLOYMENT_ID ?? "dev",
  },
  // sharp is a native module: leave it to the Node runtime rather than bundling it.
  // /uploads/[file] uses it to build the resized cover variants.
  serverExternalPackages: ["sharp"],
};

export default nextConfig;
