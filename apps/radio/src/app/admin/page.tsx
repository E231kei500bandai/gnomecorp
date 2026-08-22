import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getAllSettings } from "@/lib/settings";
import { loadStation } from "@/lib/radio/station";
import { addHours, hourKeyOf } from "@/lib/radio/time";
import { kindLabel } from "@/lib/plain";
import { OnAir, type AirItem } from "@/components/admin/onair";
import { formatStationTime, timecode } from "@/components/admin/ui";
import { ActionButton, ActionForm, AdmSubmit, Field } from "@/components/admin/forms";
import { pullTrackAction, toggleSettingAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "On Air" };

/**
 * On Air: what is playing, whether the station is healthy in one sentence each,
 * and the two emergency controls. Nothing about the engine lives here; the
 * operator glances, reads a sentence, and either relaxes or clicks the one link
 * that takes them to the fix.
 */

type Note = { tone: "ok" | "attention" | "off"; text: string; href?: string; hrefLabel?: string };

const NOTE_DOT: Record<Note["tone"], string> = {
  ok: "var(--adm-pos)",
  attention: "var(--adm-warn)",
  off: "var(--adm-neg)",
};

export default async function OnAirPage() {
  const user = await requireArea("log");
  const ctx = await loadStation({});
  const station = ctx.station;
  const now = new Date();
  const nowMs = now.getTime();
  const hourKey = hourKeyOf(now);

  const [rows, tail, holes, jobTrouble, sample, settings] = await Promise.all([
    prisma.logItem.findMany({
      where: { stationId: station.id, hourKey: { in: [hourKey, addHours(hourKey, 1)] }, droppedAt: null },
      orderBy: { startAt: "asc" },
      select: {
        id: true,
        kind: true,
        startAt: true,
        durationMs: true,
        spotUnitSeconds: true,
        unscheduledReason: true,
        track: { select: { id: true, title: true, onAirCreditName: true, artist: { select: { creditName: true } } } },
      },
    }),
    prisma.logItem.findFirst({
      where: { stationId: station.id, droppedAt: null },
      orderBy: { startAt: "desc" },
      select: { startAt: true, durationMs: true },
    }),
    prisma.logItem.count({
      where: { stationId: station.id, unscheduledReason: { not: null }, startAt: { gte: now } },
    }),
    prisma.audioJob.count({ where: { state: { in: ["FAILED", "QUARANTINED"] } } }),
    prisma.listenerSample.findFirst({
      where: { stationId: station.id, at: { gte: new Date(nowMs - 5 * 60_000) } },
      orderBy: { at: "desc" },
    }),
    getAllSettings(),
  ]);

  const items: AirItem[] = rows.map((r) => ({
    id: r.id,
    title: r.track
      ? r.track.title
      : r.spotUnitSeconds
        ? "Sponsor break"
        : r.unscheduledReason
          ? "Filler"
          : kindLabel(r.kind),
    artist: r.track ? r.track.onAirCreditName || r.track.artist?.creditName || null : null,
    kindWord: kindLabel(r.kind),
    startAtMs: r.startAt.getTime(),
    durationMs: r.durationMs,
  }));

  const off = settings.station_off || station.status !== "ACTIVE";
  const depthMs = tail ? tail.startAt.getTime() + tail.durationMs - nowMs : 0;
  const scheduledThrough = tail ? new Date(tail.startAt.getTime() + tail.durationMs) : null;
  const listeners = (sample?.web ?? 0) + (sample?.relay ?? 0);

  const notes: Note[] = [];
  if (off) {
    notes.push({ tone: "off", text: "The station is switched off. Listeners hear the fallback loop." });
  }
  if (depthMs < 2 * 3_600_000) {
    notes.push({
      tone: "attention",
      text: `The schedule runs out in about ${timecode(Math.max(0, depthMs))}. The engine may be stuck.`,
      href: "/admin/engine",
      hrefLabel: "Open the engine room",
    });
  }
  if (holes > 0) {
    notes.push({
      tone: "attention",
      text: `${holes} ${holes === 1 ? "spot" : "spots"} ahead could not be filled. A rotation is probably running thin.`,
      href: "/admin/schedule",
      hrefLabel: "Open the schedule",
    });
  }
  if (jobTrouble > 0) {
    notes.push({
      tone: "attention",
      text: `${jobTrouble} ${jobTrouble === 1 ? "file" : "files"} failed processing.`,
      href: "/admin/engine",
      hrefLabel: "Open the engine room",
    });
  }
  if (notes.length === 0 && scheduledThrough) {
    notes.push({
      tone: "ok",
      text: `All good. Music is scheduled through ${formatStationTime(scheduledThrough, station.timezone, "time")}.`,
    });
  }

  const onAirNow =
    rows.find((r) => r.startAt.getTime() <= nowMs && nowMs < r.startAt.getTime() + r.durationMs)?.track ?? null;
  const canPull = can(user.role, "library", "write");
  const canOps = can(user.role, "ops", "write");

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-3">
      <OnAir serverNowMs={nowMs} items={items} />

      <div className="adm-card">
        <div className="adm-panel-head">
          <span className="adm-section-title">Station</span>
          <span className="adm-faint text-xs">
            {listeners} listening{sample ? "" : " (no recent sample)"}
          </span>
        </div>
        <div className="px-4 py-1">
          {notes.map((n) => (
            <div key={n.text} className="adm-readout">
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="adm-state-dot mt-1 shrink-0" style={{ background: NOTE_DOT[n.tone] }} aria-hidden />
                <span className="min-w-0 text-sm">{n.text}</span>
              </span>
              {n.href && (
                <Link href={n.href} className="adm-link shrink-0 text-xs">
                  {n.hrefLabel}
                </Link>
              )}
            </div>
          ))}
        </div>
      </div>

      {(canPull || canOps) && (
        <div className="adm-card">
          <div className="adm-panel-head">
            <span className="adm-section-title">If something is wrong</span>
          </div>
          <div className="flex flex-col gap-3 px-4 py-3">
            {canPull && onAirNow && (
              <details>
                <summary className="adm-link cursor-pointer text-sm">
                  Take &quot;{onAirNow.title}&quot; off air
                </summary>
                <ActionForm action={pullTrackAction} className="mt-2 flex flex-wrap items-end gap-2">
                  <input type="hidden" name="id" value={onAirNow.id} />
                  <input type="hidden" name="mode" value="pull" />
                  <Field label="Why?">
                    <input name="reason" className="adm-input w-72" required autoComplete="off" />
                  </Field>
                  <AdmSubmit variant="danger" pendingLabel="Taking it off...">
                    Take it off air
                  </AdmSubmit>
                </ActionForm>
                <p className="adm-faint mt-1 text-xs">
                  It stops playing for everyone within a few seconds and will not be scheduled again.
                </p>
              </details>
            )}
            {canOps && (
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm">{off ? "The station is off air." : "The whole station"}</span>
                <ActionButton
                  action={toggleSettingAction}
                  fields={{ key: "station_off", value: off ? "false" : "true" }}
                  variant={off ? "pos" : "danger"}
                  confirm={off ? undefined : "Take the whole station off air? Listeners drop to the fallback loop."}
                  pendingLabel="..."
                >
                  {off ? "Put the station back on air" : "Take the station off air"}
                </ActionButton>
              </div>
            )}
          </div>
        </div>
      )}

      <details className="adm-card">
        <summary className="adm-panel-head adm-link cursor-pointer text-sm">Played earlier</summary>
        <div className="px-4 py-1">
          {items
            .filter((i) => i.startAtMs + i.durationMs <= nowMs)
            .slice(-15)
            .reverse()
            .map((i) => (
              <div key={i.id} className="adm-readout">
                <span className="min-w-0 truncate text-sm">
                  {i.title}
                  {i.artist && <span className="adm-dim"> · {i.artist}</span>}
                </span>
                <span className="adm-num adm-faint shrink-0 text-xs">
                  {formatStationTime(new Date(i.startAtMs), station.timezone, "time")}
                </span>
              </div>
            ))}
        </div>
      </details>
    </div>
  );
}
