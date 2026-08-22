import "@/lib/server-guard";
import { isPublishPaused } from "@/lib/settings";
import { publishPending, type PublishResult } from "@/lib/radio/publish";
import { loadStation } from "@/lib/radio/station";

/**
 * Write a manifest for every hour whose compiled version is ahead of its published one.
 *
 * publishPending already does the work and is idempotent by content hash, so this job
 * is a gate plus a summary. It runs at the same 60 second cadence as the compiler and
 * one tick behind it in the job order, so an hour compiled this tick reaches the bucket
 * on the next one.
 */

export interface PublishJobResult {
  skipped?: string;
  published?: number;
  epochBumps?: number;
  hours?: number;
  /** Only the hours that actually changed, so the log line stays short on a quiet tick. */
  changedHours?: string[];
}

export async function publishJob(opts: { slug?: string; now?: Date } = {}): Promise<PublishJobResult> {
  if (await isPublishPaused()) return { skipped: "publish_paused" };

  const ctx = await loadStation({ slug: opts.slug });
  const results: PublishResult[] = await publishPending({
    stationId: ctx.station.id,
    now: opts.now,
  });

  const changed = results.filter((r) => r.published);
  return {
    hours: results.length,
    published: changed.length,
    epochBumps: results.filter((r) => r.epochBumped).length,
    changedHours: changed.map((r) => r.hourKey),
  };
}
