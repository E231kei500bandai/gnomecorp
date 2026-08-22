/**
 * Presigned-URL validity windows.
 *
 * A deterministic station means every listener requests the same object at the same
 * instant. If each listener got a URL with its own expiry timestamp, every one of
 * them would be a distinct cache key, and neither the browser cache nor a CDN edge
 * could help. Snapping the window start to UTC midnight makes the URL byte-identical
 * for everyone on a given day, so a track played six times in a rotation is fetched
 * once.
 *
 * The window is deliberately much longer than the longest asset, so a URL can never
 * expire part way through an item, and long enough to survive a listener pausing for
 * an afternoon. It is deliberately NOT a month, because a presigned URL is bearer
 * access with no auth behind it.
 */

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

/** Floor `at` to the start of its UTC day. */
export function snapToUtcMidnight(at: Date): Date {
  return new Date(Math.floor(at.getTime() / MS_PER_DAY) * MS_PER_DAY);
}

/**
 * The expiry a presigned GET minted at `at` should carry. Snapped, so two callers
 * on the same day produce the same string.
 */
export function presignExpiry(at: Date, presignHours: number): Date {
  return new Date(snapToUtcMidnight(at).getTime() + presignHours * MS_PER_HOUR);
}

/**
 * True when a URL minted for this expiry should be re-minted. The re-mint job runs
 * well before expiry so a client never races it.
 */
export function needsRemint(expiresAt: Date | null | undefined, at: Date, marginHours: number): boolean {
  if (!expiresAt) return true;
  return expiresAt.getTime() - at.getTime() < marginHours * MS_PER_HOUR;
}
