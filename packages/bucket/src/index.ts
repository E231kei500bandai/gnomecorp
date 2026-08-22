import { LocalBucket, assertSafeKey, verifyLocalSignature } from "./local";
import { S3Bucket } from "./s3";
import type { BucketConfig, BucketDriver } from "./types";

export type {
  BucketConfig,
  BucketDriver,
  ObjectHead,
  PresignGetOptions,
  PresignPutOptions,
  PresignedUpload,
} from "./types";
export { LocalBucket, assertSafeKey, verifyLocalSignature } from "./local";
export { S3Bucket } from "./s3";
export { snapToUtcMidnight, presignExpiry, needsRemint } from "./window";

/** Key prefixes the estate uses. Keeping them here stops each app inventing its own. */
export const PREFIX = {
  /** Lossless or verbatim original. Never served to a listener. */
  master: "master",
  /** The rendition a listener actually plays, loudness gain baked in. */
  air: "air",
  /** Waveform peak data for the marker editor. */
  peaks: "peaks",
  /** Compiled hour manifests. */
  manifest: "manifest",
  /** Raw uploads before they are accepted. */
  incoming: "incoming",
  /** Listener voicemail. */
  mail: "mail",
  /** Recorder takes that have not been promoted to an asset. */
  take: "take",
} as const;

export function createBucket(config: BucketConfig): BucketDriver {
  return config.driver === "s3" ? new S3Bucket(config) : new LocalBucket(config);
}

function required(name: string, value: string | undefined): string {
  if (!value) throw new Error(`bucket: ${name} is not set`);
  return value;
}

/**
 * Build a driver from environment. Local is the default precisely so a fresh clone
 * runs with no vendor account and no secrets: set BUCKET_DRIVER=s3 to switch.
 */
export function bucketConfigFromEnv(env: NodeJS.ProcessEnv = process.env): BucketConfig {
  const driver = env.BUCKET_DRIVER === "s3" ? "s3" : "local";
  const presignHours = Number(env.BUCKET_PRESIGN_HOURS ?? 48);
  const publicBase = env.BUCKET_PUBLIC_BASE ?? "http://localhost:3000";
  if (driver === "local") {
    return {
      driver,
      localRoot: env.BUCKET_LOCAL_ROOT ?? "./.media",
      publicBase,
      // A dev default keeps a fresh clone runnable. Production never takes this path,
      // because production runs the s3 driver.
      signingSecret: env.BUCKET_SIGNING_SECRET ?? "dev-only-bucket-signing-secret",
      presignHours,
    };
  }
  return {
    driver,
    publicBase: required("BUCKET_PUBLIC_BASE", env.BUCKET_PUBLIC_BASE),
    presignHours,
    endpoint: required("BUCKET_ENDPOINT", env.BUCKET_ENDPOINT),
    bucket: required("BUCKET_NAME", env.BUCKET_NAME),
    region: env.BUCKET_REGION ?? "auto",
    accessKeyId: required("BUCKET_ACCESS_KEY_ID", env.BUCKET_ACCESS_KEY_ID),
    secretAccessKey: required("BUCKET_SECRET_ACCESS_KEY", env.BUCKET_SECRET_ACCESS_KEY),
  };
}

let cached: BucketDriver | null = null;

/** Process-wide driver. Cheap to call. */
export function getBucket(): BucketDriver {
  if (!cached) cached = createBucket(bucketConfigFromEnv());
  return cached;
}

/** Test seam. */
export function resetBucket(): void {
  cached = null;
}

// Re-exported for call sites that only need the guards.
export const guards = { assertSafeKey, verifyLocalSignature };

// Keep the concrete classes reachable for narrowing without a second import.
export const drivers = { LocalBucket, S3Bucket };
