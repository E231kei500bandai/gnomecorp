import { createHmac, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

import type {
  BucketConfig,
  BucketDriver,
  ObjectHead,
  PresignGetOptions,
  PresignPutOptions,
  PresignedUpload,
} from "./types";
import { presignExpiry } from "./window";

/**
 * Filesystem driver for local development.
 *
 * It imitates the production contract closely enough that application code cannot
 * tell the difference: objects are addressed by key, and playable URLs come out of
 * presignGet carrying an expiry and a signature. The app serves those URLs from a
 * single media route that verifies the signature and streams the file with Range
 * support, which is the one place local development is allowed to pipe audio bytes
 * through a route handler. In production that route does not exist and the URL
 * points straight at the bucket's custom domain.
 *
 * Keeping the signature real locally matters: it means an expired or hand-edited URL
 * fails the same way in both environments, so the client's re-resolve-then-fall-back
 * error path gets exercised during development instead of first meeting reality in
 * production.
 */

const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._\-/]*$/;

function readEntries(dir: string) {
  return fs.readdir(dir, { withFileTypes: true });
}

/** Reject anything that could escape the root or confuse a URL. */
export function assertSafeKey(key: string): void {
  if (!key || key.length > 512) throw new Error(`bucket: key length out of range: ${key.length}`);
  if (!KEY_RE.test(key)) throw new Error(`bucket: illegal key: ${key}`);
  if (key.includes("..") || key.includes("//")) throw new Error(`bucket: illegal key path: ${key}`);
}

function sign(secret: string, key: string, exp: number): string {
  return createHmac("sha256", secret).update(`${key}\n${exp}`).digest("base64url");
}

/**
 * Constant-time signature check for the media route. Returns false rather than
 * throwing, because every failure here is an ordinary 403 and never a 500.
 */
export function verifyLocalSignature(
  secret: string,
  key: string,
  exp: number,
  sig: string,
  now: Date = new Date(),
): boolean {
  if (!Number.isFinite(exp) || exp * 1000 < now.getTime()) return false;
  let expected: Buffer;
  try {
    assertSafeKey(key);
    expected = Buffer.from(sign(secret, key, exp), "utf8");
  } catch {
    return false;
  }
  const given = Buffer.from(sig, "utf8");
  if (expected.length !== given.length) return false;
  return timingSafeEqual(expected, given);
}

export class LocalBucket implements BucketDriver {
  readonly kind = "local" as const;
  private readonly root: string;
  private readonly publicBase: string;
  private readonly secret: string;
  private readonly presignHours: number;

  constructor(config: BucketConfig) {
    if (!config.localRoot) throw new Error("bucket: localRoot is required for the local driver");
    if (!config.signingSecret) throw new Error("bucket: signingSecret is required for the local driver");
    this.root = path.resolve(config.localRoot);
    this.publicBase = config.publicBase.replace(/\/+$/, "");
    this.secret = config.signingSecret;
    this.presignHours = config.presignHours;
  }

  private resolve(key: string): string {
    assertSafeKey(key);
    const full = path.resolve(this.root, key);
    // Defence in depth. assertSafeKey already blocks traversal, but a resolved path
    // outside the root is the failure that actually matters, so check the outcome
    // rather than trusting the input filter.
    if (full !== this.root && !full.startsWith(this.root + path.sep)) {
      throw new Error(`bucket: key escapes root: ${key}`);
    }
    return full;
  }

  private async statHead(key: string, full: string, contentType: string | null): Promise<ObjectHead> {
    const st = await fs.stat(full);
    return {
      key,
      bytes: st.size,
      contentType,
      etag: `${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}`,
      lastModified: new Date(st.mtimeMs),
    };
  }

  private typePath(full: string): string {
    return `${full}.type`;
  }

  async putFile(key: string, filePath: string, contentType: string): Promise<ObjectHead> {
    const full = this.resolve(key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.copyFile(filePath, full);
    await fs.writeFile(this.typePath(full), contentType, "utf8");
    return this.statHead(key, full, contentType);
  }

  async put(key: string, body: Uint8Array | string, contentType: string): Promise<ObjectHead> {
    const full = this.resolve(key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, body);
    await fs.writeFile(this.typePath(full), contentType, "utf8");
    return this.statHead(key, full, contentType);
  }

  async getBytes(key: string): Promise<Uint8Array> {
    const full = this.resolve(key);
    return new Uint8Array(await fs.readFile(full));
  }

  /** Absolute path on disk. Local driver only, used by the media route to stream. */
  pathFor(key: string): string {
    return this.resolve(key);
  }

  async head(key: string): Promise<ObjectHead | null> {
    const full = this.resolve(key);
    try {
      const contentType = await fs.readFile(this.typePath(full), "utf8").catch(() => null);
      return await this.statHead(key, full, contentType);
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return null;
      throw e;
    }
  }

  async delete(key: string): Promise<void> {
    const full = this.resolve(key);
    await fs.rm(full, { force: true });
    await fs.rm(this.typePath(full), { force: true });
  }

  async list(prefix: string, limit = 1000): Promise<string[]> {
    const out: string[] = [];
    const base = path.resolve(this.root, prefix);
    const walk = async (dir: string): Promise<void> => {
      if (out.length >= limit) return;
      // Annotating from ReturnType<typeof fs.readdir> resolves to the Buffer-named
      // overload, so let the call site infer instead.
      let entries: Awaited<ReturnType<typeof readEntries>>;
      try {
        entries = await readEntries(dir);
      } catch {
        return;
      }
      for (const e of entries) {
        if (out.length >= limit) return;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) await walk(full);
        else if (!e.name.endsWith(".type")) {
          out.push(path.relative(this.root, full).split(path.sep).join("/"));
        }
      }
    };
    await walk(base);
    return out.sort();
  }

  async presignGet(key: string, options: PresignGetOptions = {}): Promise<string> {
    assertSafeKey(key);
    const exp = Math.floor(presignExpiry(options.windowStart ?? new Date(), this.presignHours).getTime() / 1000);
    const sig = sign(this.secret, key, exp);
    const qs = new URLSearchParams({ exp: String(exp), sig });
    if (options.downloadAs) qs.set("dl", options.downloadAs);
    return `${this.publicBase}/media/${key}?${qs.toString()}`;
  }

  async presignPut(key: string, options: PresignPutOptions): Promise<PresignedUpload> {
    assertSafeKey(key);
    const ttl = options.ttlSeconds ?? 900;
    const expiresAt = new Date(Date.now() + ttl * 1000);
    const exp = Math.floor(expiresAt.getTime() / 1000);
    const sig = sign(this.secret, key, exp);
    const qs = new URLSearchParams({
      exp: String(exp),
      sig,
      ct: options.contentType,
      max: String(options.maxBytes),
    });
    return {
      url: `${this.publicBase}/api/media/put/${key}?${qs.toString()}`,
      method: "PUT",
      headers: { "content-type": options.contentType },
      expiresAt,
    };
  }
}
