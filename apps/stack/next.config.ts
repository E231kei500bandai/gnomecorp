import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { NextConfig } from "next";

/**
 * A unique-per-build deployment id for Next's version-skew protection (see
 * `deploymentId` below). It MUST be identical in the client bundle (baked at
 * build) and on the server (read at runtime) - if they ever differ, every client
 * hard-reloads in a loop. So: prefer an injected id; otherwise generate one ONCE
 * at build and persist it in a gitignored file that ships in the image, so the
 * runtime reads back the exact same value. Any failure falls back to `undefined`
 * (skew protection off - the prior behavior), never to an inconsistent value.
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

// Security headers. GnomeStack had none; this hardens it now that it serves public
// ads. The CSP reflects Stack's ACTUAL resources: same-origin /uploads + next/font
// (self-hosted) + the inline theme script/inline styles. Post/comment/logo images are
// same-origin, but player heads (mc-heads.net) + avatars + user-referenced images vary,
// so img-src allows any https image (images can't execute) rather than break content.
// Post embeds are YouTube (youtube-nocookie); the only other frame is the GnomePay ad.
const isDev = process.env.NODE_ENV === "development";
const adsOrigin = (process.env.GNOMEADS_BASE_URL || "https://gnomepay.org").replace(/\/+$/, "");
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "connect-src 'self'",
  `frame-src ${adsOrigin} https://www.youtube-nocookie.com`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  // Shared workspace packages ship as raw TS; Next must transpile them.
  transpilePackages: ["@gnomecorp/money", "@gnomecorp/dcapi-client", "@gnomecorp/payments-core"],
  // Stale-client deploy-skew protection: when a browser still running an OLD build
  // (a tab cached from before a deploy) makes a navigation or Server Function call,
  // Next sees the deployment-id mismatch and forces a full reload onto the current
  // build instead of running the stale code. Without this, a stale tab's "Sign in"
  // server action mangled the Discord OAuth/PKCE flow (the 2026-06-30 sign-in
  // incident); a hard refresh was the only fix. See node_modules/next/dist/docs
  // .../config/next-config-js/deploymentId.md.
  deploymentId: DEPLOYMENT_ID,
  // Inline the build id into BOTH the server and client bundles so the admin panel
  // can show server-vs-client build and surface stale-client deploy skew. Uses the
  // same per-build id as deploymentId so the readout is meaningful even on CLI
  // deploys (where RAILWAY_GIT_COMMIT_SHA isn't set).
  env: {
    NEXT_PUBLIC_BUILD_ID: DEPLOYMENT_ID ?? "dev",
  },
  // sharp is a native module (uploads/[file] uses it for ?w= variants); keep it
  // external to the server bundle instead of letting the bundler mangle it.
  serverExternalPackages: ["sharp"],
  // Canonical host. Auth.js builds the OAuth redirect_uri from AUTH_URL (the apex
  // https://gnomestack.com) and always returns users to the apex callback, but the
  // PKCE/state/CSRF cookies are host-only - bound to whatever host the sign-in
  // STARTED on. A sign-in begun on www.gnomestack.com therefore sets its pkce
  // cookie on www, then lands on the apex callback where that cookie isn't sent,
  // producing "InvalidCheck: pkceCodeVerifier could not be parsed" and a failed
  // sign-in. Force www → apex up front so the flow always starts and ends on the
  // same host. Scoped to www only so Railway's health checks (which hit the
  // internal/railway host, not www) are never redirected.
  async redirects() {
    return [
      {
        source: "/:path*",
        has: [{ type: "host", value: "www.gnomestack.com" }],
        destination: "https://gnomestack.com/:path*",
        permanent: true,
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default nextConfig;
