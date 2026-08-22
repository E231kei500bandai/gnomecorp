# @gnomecorp/bucket

Object storage for the estate, behind one seam. Raw TS via workspace dep plus Next `transpilePackages`, no build step, same as the other shared packages.

## Why this exists

Two reasons, and the second is the expensive one.

**Vendor isolation.** Every read and write of a media object goes through a `BucketDriver`, so swapping Cloudflare R2 for a Railway Storage Bucket, or for anything else S3-shaped, is one file rather than a hundred call sites.

**Egress.** Railway meters service egress at $0.05/GB and bucket egress at zero. A 24/7 audio station moves roughly 43 MB per listener-hour, so at 500 concurrent listeners the difference between serving from the bucket and serving through a route handler is about $788 a month against about $1. The rule that keeps that true: **a listener-facing audio URL is always produced by `presignGet`, and audio bytes are never piped through an application route handler in production.**

The local driver deliberately breaks that rule, because in development there is no bucket domain to point at. That is the one exception, and it is why the app's `/media/[...key]` route exists only in local mode.

## Drivers

`local` (default) stores objects on the filesystem and mints signed URLs against the app's own origin. A fresh clone runs with no vendor account and no secrets.

`s3` targets Cloudflare R2 or any S3-compatible endpoint. The AWS SDK is imported lazily through a non-literal specifier, so this package has no hard dependency on it and a missing SDK fails when someone configures the driver rather than at import time.

```
BUCKET_DRIVER            local | s3          (default local)
BUCKET_PUBLIC_BASE       origin URLs are built against
BUCKET_PRESIGN_HOURS     48
BUCKET_LOCAL_ROOT        local driver only, default ./.media
BUCKET_SIGNING_SECRET    local driver only
BUCKET_ENDPOINT          s3 driver only
BUCKET_NAME              s3 driver only
BUCKET_REGION            s3 driver only, default "auto"
BUCKET_ACCESS_KEY_ID     s3 driver only
BUCKET_SECRET_ACCESS_KEY s3 driver only
```

## Snapped expiry

`presignGet` snaps the validity window to UTC midnight rather than starting it at the current instant. A deterministic radio station has every listener requesting the same object in the same second, and a per-caller expiry timestamp would make every one of those a distinct cache key. Snapping means one URL per object per day, so the browser cache and the CDN edge both work.

The window is much longer than the longest asset, so a URL cannot expire part way through an item, and long enough to survive a listener pausing for an afternoon. It is not a month, because a presigned URL is bearer access with nothing behind it.

## Keys

`assertSafeKey` is the gate. Keys are `[A-Za-z0-9][A-Za-z0-9._-/]*`, under 512 characters, with no `..` and no empty segments. The local driver additionally checks the resolved path stays under the root, because the outcome is what matters rather than the input filter.

Prefixes live in `PREFIX`: `master/` (lossless, never served), `air/` (what a listener plays, loudness gain baked in), `peaks/`, `manifest/`, `incoming/`, `mail/`, `take/`.

Air renditions are keyed by transcode version (`air/<trackId>/<version>.opus`), so re-rendering a catalogue at a new loudness target writes new objects and flips a column, with no window where a track has no playable asset.
