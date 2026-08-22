/**
 * The object-storage seam for the estate.
 *
 * Everything that reads or writes a media object goes through a BucketDriver, so
 * the vendor is one file rather than a hundred call sites. Two drivers exist: a
 * filesystem driver for local development, and an S3 driver for Cloudflare R2 (or
 * any S3-compatible endpoint) in production.
 *
 * The load-bearing rule this package exists to enforce: a listener-facing audio URL
 * is ALWAYS produced by presignGet, and audio bytes are never piped through an
 * application route handler in production. Service egress is billed per GB where
 * bucket egress is free, so a tidy-looking `/audio/[id]` route is the difference
 * between a few dollars a month and several hundred.
 */

export interface ObjectHead {
  key: string;
  bytes: number;
  contentType: string | null;
  /** Strong or weak validator from the store, when it has one. */
  etag: string | null;
  lastModified: Date | null;
}

export interface PresignGetOptions {
  /**
   * Start of the validity window. Callers should leave this unset and let the
   * driver snap it, which is what makes a URL byte-identical for every listener on
   * a given day and therefore cacheable by the browser across a rotation.
   */
  windowStart?: Date;
  /** Response content type override, where the store supports it. */
  contentType?: string;
  /** Filename for a download disposition. Omit for inline playback. */
  downloadAs?: string;
}

export interface PresignPutOptions {
  contentType: string;
  /** Hard byte ceiling the store should enforce, not just the client. */
  maxBytes: number;
  /** Seconds the upload URL stays usable. Short by default. */
  ttlSeconds?: number;
}

export interface PresignedUpload {
  url: string;
  method: "PUT";
  headers: Record<string, string>;
  expiresAt: Date;
}

export interface BucketDriver {
  readonly kind: "local" | "s3";

  /** Write bytes from a local file path. Used by the render pipeline. */
  putFile(key: string, filePath: string, contentType: string): Promise<ObjectHead>;

  /** Write bytes directly. Used for manifests and other small generated objects. */
  put(key: string, body: Uint8Array | string, contentType: string): Promise<ObjectHead>;

  /** Read a whole object. Only for small objects such as manifests, never audio. */
  getBytes(key: string): Promise<Uint8Array>;

  head(key: string): Promise<ObjectHead | null>;

  delete(key: string): Promise<void>;

  /** List keys under a prefix. Paginates internally. */
  list(prefix: string, limit?: number): Promise<string[]>;

  /** A URL a browser can play or fetch directly, without touching the app. */
  presignGet(key: string, options?: PresignGetOptions): Promise<string>;

  /** A URL a browser can upload to directly, without the bytes touching the app. */
  presignPut(key: string, options: PresignPutOptions): Promise<PresignedUpload>;
}

export interface BucketConfig {
  driver: "local" | "s3";
  /** Filesystem root for the local driver. */
  localRoot?: string;
  /**
   * Origin the local driver builds URLs against, e.g. http://localhost:3000. In
   * production this is the R2 custom domain.
   */
  publicBase: string;
  /** Secret used to sign local presigned URLs. Local driver only. */
  signingSecret?: string;
  /** How long a presigned GET stays valid. Longer than the longest asset by a wide margin. */
  presignHours: number;
  endpoint?: string;
  bucket?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
}
