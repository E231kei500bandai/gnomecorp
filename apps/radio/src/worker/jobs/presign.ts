import "@/lib/server-guard";
import { getBucket, needsRemint, presignExpiry } from "@gnomecorp/bucket";
import { isPublishPaused } from "@/lib/settings";
import { manifestKey } from "@/lib/radio/manifest";
import { publishHour } from "@/lib/radio/publish";
import { loadStation } from "@/lib/radio/station";
import { addHours, hourKeyOf } from "@/lib/radio/time";

/**
 * Re-mint the presigned URLs inside published manifests before they expire.
 *
 * A presigned GET expires at snapToUtcMidnight(mintTime) + presignHours, so the URLs
 * inside a manifest are only as fresh as the last time that manifest was written. An
 * hour published on Monday and never touched again carries Monday's URLs, and if
 * nothing recompiles it, its audio stops resolving on Wednesday morning while the log
 * still looks perfectly healthy.
 *
 * The manifest object's own lastModified is the honest upper bound on when its URLs
 * were minted, so that is what this reads. There is no need to parse a URL, and
 * nothing here is driver specific.
 *
 * Re-minting is done by republishing the hour, which is safe to call when nothing has
 * changed: publishHour compares the content hash, and a URL that has not rolled yet
 * produces the identical manifest and no PUT. So this job costs one HEAD per hour on
 * most runs and does real work only on the day the window rolls.
 */

/** How close to expiry a URL may get before it is re-minted. Half the default window. */
const REMINT_MARGIN_HOURS = 12;

export interface PresignJobResult {
  skipped?: string;
  checked: number;
  reminted: number;
  hours: string[];
}

export async function presignJob(opts: { slug?: string; now?: Date } = {}): Promise<PresignJobResult> {
  if (await isPublishPaused()) return { skipped: "publish_paused", checked: 0, reminted: 0, hours: [] };

  const ctx = await loadStation({ slug: opts.slug });
  const station = ctx.station;
  const now = opts.now ?? new Date();
  const bucket = getBucket();
  const presignHours = Number(process.env.BUCKET_PRESIGN_HOURS ?? 48);

  const first = hourKeyOf(now);
  const hours = Array.from({ length: Math.max(1, station.logHorizonHours) }, (_, i) => addHours(first, i));

  const out: PresignJobResult = { checked: 0, reminted: 0, hours: [] };

  for (const hourKey of hours) {
    const head = await bucket.head(manifestKey(station.slug, hourKey));
    // Nothing published yet for this hour. The publish job owns that case.
    if (!head?.lastModified) continue;
    out.checked += 1;
    if (!needsRemint(presignExpiry(head.lastModified, presignHours), now, REMINT_MARGIN_HOURS)) continue;

    const res = await publishHour({ stationId: station.id, hourKey, now });
    if (res.published) {
      out.reminted += 1;
      out.hours.push(hourKey);
    }
  }

  return out;
}
