import { promises as fs } from "node:fs";

import type {
  BucketConfig,
  BucketDriver,
  ObjectHead,
  PresignGetOptions,
  PresignPutOptions,
  PresignedUpload,
} from "./types";
import { assertSafeKey } from "./local";
import { presignExpiry } from "./window";

/**
 * S3-compatible driver, targeting Cloudflare R2.
 *
 * The AWS SDK is imported lazily through a non-literal specifier so this package
 * carries no hard dependency on it. Local development runs the filesystem driver and
 * never installs the SDK; production installs it on the one service that needs it.
 * A missing SDK therefore fails at the moment someone actually configures the s3
 * driver, with a message that says what to install, rather than at import time in an
 * app that was never going to use it.
 */

interface S3ClientLike {
  send(command: unknown): Promise<Record<string, unknown>>;
}

interface S3Module {
  S3Client: new (config: unknown) => S3ClientLike;
  PutObjectCommand: new (input: unknown) => unknown;
  GetObjectCommand: new (input: unknown) => unknown;
  HeadObjectCommand: new (input: unknown) => unknown;
  DeleteObjectCommand: new (input: unknown) => unknown;
  ListObjectsV2Command: new (input: unknown) => unknown;
}

interface PresignerModule {
  getSignedUrl(client: unknown, command: unknown, options: { expiresIn: number }): Promise<string>;
}

/**
 * Load through a constructed function so no bundler can see the specifier.
 *
 * A plain dynamic import with a variable specifier is still resolved statically by
 * Turbopack and webpack, which emits a "Module not found" error on every build of an
 * app that runs the local driver and never installs the AWS SDK. Hiding the import
 * behind `new Function` is the only form that survives both bundlers, and it is safe
 * because the specifiers are compile-time constants right here.
 */
const dynamicImport = new Function("specifier", "return import(specifier);") as (
  specifier: string,
) => Promise<unknown>;

async function loadSdk(): Promise<{ s3: S3Module; presigner: PresignerModule }> {
  const clientSpecifier = "@aws-sdk/client-s3";
  const presignerSpecifier = "@aws-sdk/s3-request-presigner";
  try {
    const [s3, presigner] = (await Promise.all([
      dynamicImport(clientSpecifier),
      dynamicImport(presignerSpecifier),
    ])) as [S3Module, PresignerModule];
    return { s3, presigner };
  } catch (e) {
    throw new Error(
      "bucket: the s3 driver needs @aws-sdk/client-s3 and @aws-sdk/s3-request-presigner installed. " +
        `Original error: ${(e as Error)?.message ?? e}`,
    );
  }
}

export class S3Bucket implements BucketDriver {
  readonly kind = "s3" as const;
  private readonly config: BucketConfig;
  private client: S3ClientLike | null = null;
  private sdk: { s3: S3Module; presigner: PresignerModule } | null = null;

  constructor(config: BucketConfig) {
    for (const field of ["endpoint", "bucket", "accessKeyId", "secretAccessKey"] as const) {
      if (!config[field]) throw new Error(`bucket: ${field} is required for the s3 driver`);
    }
    this.config = config;
  }

  private async ready(): Promise<{ client: S3ClientLike; sdk: { s3: S3Module; presigner: PresignerModule } }> {
    if (!this.sdk) this.sdk = await loadSdk();
    if (!this.client) {
      this.client = new this.sdk.s3.S3Client({
        region: this.config.region ?? "auto",
        endpoint: this.config.endpoint,
        credentials: {
          accessKeyId: this.config.accessKeyId,
          secretAccessKey: this.config.secretAccessKey,
        },
      });
    }
    return { client: this.client, sdk: this.sdk };
  }

  private headFrom(key: string, res: Record<string, unknown>): ObjectHead {
    const lm = res.LastModified;
    return {
      key,
      bytes: Number(res.ContentLength ?? 0),
      contentType: (res.ContentType as string | undefined) ?? null,
      etag: (res.ETag as string | undefined) ?? null,
      lastModified: lm instanceof Date ? lm : null,
    };
  }

  async putFile(key: string, filePath: string, contentType: string): Promise<ObjectHead> {
    return this.put(key, new Uint8Array(await fs.readFile(filePath)), contentType);
  }

  async put(key: string, body: Uint8Array | string, contentType: string): Promise<ObjectHead> {
    assertSafeKey(key);
    const { client, sdk } = await this.ready();
    await client.send(
      new sdk.s3.PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
    const head = await this.head(key);
    if (!head) throw new Error(`bucket: object vanished immediately after write: ${key}`);
    return head;
  }

  async getBytes(key: string): Promise<Uint8Array> {
    assertSafeKey(key);
    const { client, sdk } = await this.ready();
    const res = await client.send(new sdk.s3.GetObjectCommand({ Bucket: this.config.bucket, Key: key }));
    const body = res.Body as { transformToByteArray?: () => Promise<Uint8Array> } | undefined;
    if (!body?.transformToByteArray) throw new Error(`bucket: unexpected body shape for ${key}`);
    return body.transformToByteArray();
  }

  async head(key: string): Promise<ObjectHead | null> {
    assertSafeKey(key);
    const { client, sdk } = await this.ready();
    try {
      const res = await client.send(new sdk.s3.HeadObjectCommand({ Bucket: this.config.bucket, Key: key }));
      return this.headFrom(key, res);
    } catch (e) {
      const name = (e as { name?: string })?.name;
      const status = (e as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
      if (name === "NotFound" || name === "NoSuchKey" || status === 404) return null;
      throw e;
    }
  }

  async delete(key: string): Promise<void> {
    assertSafeKey(key);
    const { client, sdk } = await this.ready();
    await client.send(new sdk.s3.DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }));
  }

  async list(prefix: string, limit = 1000): Promise<string[]> {
    const { client, sdk } = await this.ready();
    const out: string[] = [];
    let token: string | undefined;
    do {
      const res = await client.send(
        new sdk.s3.ListObjectsV2Command({
          Bucket: this.config.bucket,
          Prefix: prefix,
          ContinuationToken: token,
          MaxKeys: Math.min(1000, limit - out.length),
        }),
      );
      for (const entry of (res.Contents as { Key?: string }[] | undefined) ?? []) {
        if (entry.Key) out.push(entry.Key);
      }
      token = res.IsTruncated ? (res.NextContinuationToken as string | undefined) : undefined;
    } while (token && out.length < limit);
    return out;
  }

  async presignGet(key: string, options: PresignGetOptions = {}): Promise<string> {
    assertSafeKey(key);
    const { client, sdk } = await this.ready();
    const now = options.windowStart ?? new Date();
    const expiresAt = presignExpiry(now, this.config.presignHours);
    // Snapped expiry means every listener on a given day receives the identical URL,
    // so the browser cache and the CDN edge both see one cache key per object per day.
    const expiresIn = Math.max(60, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
    return sdk.presigner.getSignedUrl(
      client,
      new sdk.s3.GetObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        ResponseContentType: options.contentType,
        ResponseContentDisposition: options.downloadAs ? `attachment; filename="${options.downloadAs}"` : undefined,
      }),
      { expiresIn },
    );
  }

  async presignPut(key: string, options: PresignPutOptions): Promise<PresignedUpload> {
    assertSafeKey(key);
    const { client, sdk } = await this.ready();
    const ttl = options.ttlSeconds ?? 900;
    const url = await sdk.presigner.getSignedUrl(
      client,
      new sdk.s3.PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        ContentType: options.contentType,
        ContentLength: options.maxBytes,
      }),
      { expiresIn: ttl },
    );
    return {
      url,
      method: "PUT",
      headers: { "content-type": options.contentType },
      expiresAt: new Date(Date.now() + ttl * 1000),
    };
  }
}
