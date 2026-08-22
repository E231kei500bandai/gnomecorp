import { createReadStream } from "node:fs";
import { Readable } from "node:stream";

import { drivers, getBucket, verifyLocalSignature } from "@gnomecorp/bucket";

/**
 * LOCAL DEVELOPMENT ONLY. THIS ROUTE DOES NOT EXIST IN PRODUCTION.
 *
 * In production every audio URL a listener sees points at the bucket's own domain,
 * because bucket egress is free and service egress is $0.05/GB. The same 15 TB a
 * 500-listener station moves in a month costs nothing through R2 and $788 through
 * a Next route handler. That is the single load-bearing cost decision in the whole
 * product, and this file is the one place it is deliberately broken, because a
 * laptop has no bucket domain and the local driver writes to disk.
 *
 * It exists so local development exercises the real client path rather than a
 * simplified one: presignGet produces a signed, expiring URL either way, so an
 * expired or hand-edited URL fails here exactly as it does at the CDN, and the
 * player's re-resolve-then-fall-back error path gets used during development
 * instead of first meeting reality in production.
 *
 * RANGE SUPPORT IS NOT OPTIONAL. The whole design joins listeners mid-item by
 * setting currentTime and letting the browser fetch the byte range it needs. A
 * server that answers 200 with the whole body turns every mid-song join into a
 * full download and a long silence, and seeking stops working at all.
 */

export const dynamic = "force-dynamic";

/** Matches bucketConfigFromEnv's default so a fresh clone runs with no secrets. */
function signingSecret(): string {
  return process.env.BUCKET_SIGNING_SECRET ?? "dev-only-bucket-signing-secret";
}

const EXT_TYPES: Record<string, string> = {
  opus: "audio/ogg",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  mp4: "audio/mp4",
  aac: "audio/aac",
  mp3: "audio/mpeg",
  flac: "audio/flac",
  wav: "audio/wav",
  json: "application/json",
  dat: "application/octet-stream",
};

function typeFor(key: string, stored: string | null): string {
  if (stored) return stored;
  const ext = key.slice(key.lastIndexOf(".") + 1).toLowerCase();
  return EXT_TYPES[ext] ?? "application/octet-stream";
}

interface Span {
  start: number;
  end: number;
}

/**
 * Parse a single byte range against a known size.
 *
 * Returns null when there is no range to honour (absent, or a multipart request we
 * decline to serve as multipart, which RFC 9110 permits answering with the whole
 * representation), and "unsatisfiable" for a range that starts past the end.
 */
export function parseRange(header: string | null, size: number): Span | null | "unsatisfiable" {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;

  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return null;

  if (rawStart === "") {
    // A suffix range: the last N bytes. Safari asks for these when probing a file.
    const wanted = Number(rawEnd);
    if (!Number.isFinite(wanted) || wanted <= 0) return "unsatisfiable";
    const start = Math.max(0, size - wanted);
    return { start, end: size - 1 };
  }

  const start = Number(rawStart);
  if (!Number.isFinite(start) || start >= size) return "unsatisfiable";
  const end = rawEnd === "" ? size - 1 : Math.min(size - 1, Number(rawEnd));
  if (!Number.isFinite(end) || end < start) return "unsatisfiable";
  return { start, end };
}

interface Resolved {
  path: string;
  bytes: number;
  contentType: string;
  disposition: string | null;
}

async function resolve(request: Request, key: string): Promise<Resolved | Response> {
  const bucket = getBucket();
  if (!(bucket instanceof drivers.LocalBucket)) {
    // Production serves from the bucket domain. Answering here would quietly move
    // the whole audience onto the billed path.
    return new Response("Not found", { status: 404 });
  }

  const url = new URL(request.url);
  const exp = Number(url.searchParams.get("exp"));
  const sig = url.searchParams.get("sig") ?? "";
  if (!verifyLocalSignature(signingSecret(), key, exp, sig)) {
    return new Response("Forbidden", { status: 403 });
  }

  const head = await bucket.head(key).catch(() => null);
  if (!head) return new Response("Not found", { status: 404 });

  const downloadAs = url.searchParams.get("dl");
  return {
    path: bucket.pathFor(key),
    bytes: head.bytes,
    contentType: typeFor(key, head.contentType),
    // Quoted and stripped of anything that could break out of the header value.
    disposition: downloadAs ? `attachment; filename="${downloadAs.replace(/[^\w.\- ]+/g, "_")}"` : null,
  };
}

function baseHeaders(file: Resolved): Headers {
  const headers = new Headers({
    "content-type": file.contentType,
    "accept-ranges": "bytes",
    // The object is immutable and the URL carries its own expiry, so a long cache
    // is safe and is what keeps a listener from refetching across a rotation.
    "cache-control": "private, max-age=3600",
  });
  if (file.disposition) headers.set("content-disposition", file.disposition);
  return headers;
}

function body(path: string, span: Span | null, signal: AbortSignal): ReadableStream<Uint8Array> {
  const stream = span
    ? createReadStream(path, { start: span.start, end: span.end })
    : createReadStream(path);
  // A listener who skips away mid-download leaves the read open otherwise, and a
  // station keeps a lot of tabs open.
  signal.addEventListener("abort", () => stream.destroy(), { once: true });
  return Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>;
}

export async function GET(request: Request, ctx: RouteContext<"/media/[...key]">) {
  const { key: parts } = await ctx.params;
  const key = parts.join("/");

  const file = await resolve(request, key);
  if (file instanceof Response) return file;

  const range = parseRange(request.headers.get("range"), file.bytes);

  if (range === "unsatisfiable") {
    const headers = baseHeaders(file);
    headers.set("content-range", `bytes */${file.bytes}`);
    return new Response(null, { status: 416, headers });
  }

  const headers = baseHeaders(file);
  if (range) {
    headers.set("content-range", `bytes ${range.start}-${range.end}/${file.bytes}`);
    headers.set("content-length", String(range.end - range.start + 1));
    return new Response(body(file.path, range, request.signal), { status: 206, headers });
  }

  headers.set("content-length", String(file.bytes));
  return new Response(body(file.path, null, request.signal), { status: 200, headers });
}

/** Some players HEAD an object before they will seek in it. */
export async function HEAD(request: Request, ctx: RouteContext<"/media/[...key]">) {
  const { key: parts } = await ctx.params;
  const file = await resolve(request, parts.join("/"));
  if (file instanceof Response) return new Response(null, { status: file.status });

  const headers = baseHeaders(file);
  headers.set("content-length", String(file.bytes));
  return new Response(null, { status: 200, headers });
}
