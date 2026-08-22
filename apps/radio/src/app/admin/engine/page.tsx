import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getAllSettings, SETTING_KEYS } from "@/lib/settings";
import { clearanceVersion } from "@/lib/radio/clearance";
import { loadStation } from "@/lib/radio/station";
import { hourKeyOf } from "@/lib/radio/time";
import { kindLabel, rotation, switchLabel } from "@/lib/plain";
import { ActionButton, ActionForm, AdmSubmit, Field } from "@/components/admin/forms";
import {
  AdminEmpty,
  Fixed,
  Kpi,
  KpiGrid,
  Pill,
  Section,
  State,
  TableWrap,
  ago,
  formatStationTime,
  type PillTone,
} from "@/components/admin/ui";
import {
  bumpClearanceAction,
  cancelJobAction,
  compileHorizonAction,
  publishHourAction,
  recompileHourAction,
  requeueJobAction,
  rerenderTrackAction,
  toggleSettingAction,
} from "../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Engine" };

/**
 * The engine room: the back of the rack, plainly labeled but allowed to be
 * technical. Switches, the processing queue, the schedule-building controls,
 * loudness outliers and the audit tail. The raw hour log lives one click away
 * at /admin/engine/log.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;

/** Mirrors the worker's schedule. A job is tinted stale past three missed runs. */
const CADENCE_MS: Record<string, number> = {
  compile: MIN,
  publish: MIN,
  asRun: MIN,
  runAudioJobs: 30_000,
  reclaimStuckJobs: 5 * MIN,
  releaseReviewClaims: 5 * MIN,
  health: 5 * MIN,
  presign: HOUR,
  bulletinDraft: 6 * HOUR,
  assetAudit: 24 * HOUR,
  catalogueHealth: 24 * HOUR,
  mailRetention: 24 * HOUR,
  purgeExpiredAudio: 24 * HOUR,
};

const JOB_TONE: Record<string, PillTone | undefined> = {
  DONE: "pos",
  QUEUED: "warn",
  RUNNING: "warn",
  FAILED: "neg",
  QUARANTINED: "neg",
};

/** Past this the difference is audible against the rest of the rotation. */
const OFF_TARGET_DB = 1;
/** Loudness range wide enough that quiet passages disappear under a car radio. */
const WIDE_LRA = 14;

type Reason = { label: string; tone: "warn" | "neg" };

function summarize(v: string | null, max = 160): string {
  if (!v) return "";
  return v.length > max ? `${v.slice(0, max)}...` : v;
}

export default async function EnginePage() {
  const user = await requireArea("ops");
  const ctx = await loadStation({});
  const station = ctx.station;
  const canOps = can(user.role, "ops", "write");
  const canLog = can(user.role, "log", "write");
  const canLibrary = can(user.role, "library", "write");
  const { lufsTarget, truePeakDbtp } = station;

  // One clock reading for the whole render, so two rows cannot disagree about "now".
  const now = new Date().getTime();
  const currentHourKey = hourKeyOf(new Date(now));

  const [settings, clearance, audioJobs, queued, running, broken, runs, failures24, audits, tracks] = await Promise.all([
    getAllSettings(),
    clearanceVersion(),
    prisma.audioJob.findMany({
      orderBy: [{ state: "asc" }, { createdAt: "desc" }],
      take: 60,
      include: { track: { select: { id: true, title: true } } },
    }),
    prisma.audioJob.count({ where: { state: "QUEUED" } }),
    prisma.audioJob.count({ where: { state: "RUNNING" } }),
    prisma.audioJob.count({ where: { state: { in: ["FAILED", "QUARANTINED"] } } }),
    prisma.jobRun.findMany({ orderBy: { startedAt: "desc" }, take: 300 }),
    prisma.jobRun.count({ where: { ok: false, startedAt: { gte: new Date(now - 24 * HOUR) } } }),
    prisma.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 60 }),
    prisma.track.findMany({
      where: {
        stationId: station.id,
        state: { notIn: ["REJECTED", "WITHDRAWN", "RETIRED"] },
        OR: [{ airOpusKey: { not: null } }, { airAacKey: { not: null } }],
      },
      select: {
        id: true,
        title: true,
        kind: true,
        state: true,
        category: true,
        lufsIntegrated: true,
        truePeakDb: true,
        lra: true,
        playoutGainDb: true,
        playoutGainClamped: true,
        loudnormLinearHeld: true,
        clipped: true,
        qcNote: true,
        masterKey: true,
      },
      take: 2000,
    }),
  ]);

  // Newest run per worker job, plus how many of the recent runs failed.
  const latest = new Map<string, (typeof runs)[number]>();
  const failed = new Map<string, number>();
  for (const r of runs) {
    if (!latest.has(r.job)) latest.set(r.job, r);
    if (r.ok === false) failed.set(r.job, (failed.get(r.job) ?? 0) + 1);
  }
  const workerJobs = [...latest.values()].sort((a, b) => a.job.localeCompare(b.job));
  const isStale = (j: (typeof runs)[number]) => {
    const cadence = CADENCE_MS[j.job] ?? 24 * HOUR;
    const at = (j.finishedAt ?? j.startedAt).getTime();
    return now - at > Math.max(3 * cadence, 5 * MIN);
  };
  const stale = workerJobs.filter(isStale).length;

  // Everything that came out of the render off target, worst first. A row with a
  // neg flag outranks any distance: a linear fallback or a clamped gain is a
  // quality event a re-render can fix and a louder number cannot.
  const flagged = tracks
    .map((t) => {
      const distance = t.lufsIntegrated === null ? 0 : Math.abs(t.lufsIntegrated - lufsTarget);
      const reasons: Reason[] = [];
      if (t.lufsIntegrated === null) reasons.push({ label: "not measured", tone: "warn" });
      else if (distance > OFF_TARGET_DB) reasons.push({ label: `${distance.toFixed(1)} dB off target`, tone: "warn" });
      if (t.truePeakDb !== null && t.truePeakDb > truePeakDbtp) reasons.push({ label: "over the ceiling", tone: "neg" });
      if (!t.loudnormLinearHeld) reasons.push({ label: "linear fell back", tone: "neg" });
      if (t.clipped) reasons.push({ label: "clipped", tone: "neg" });
      if (t.playoutGainClamped) reasons.push({ label: "gain clamped", tone: "warn" });
      if (t.lra !== null && t.lra > WIDE_LRA) reasons.push({ label: `LRA ${t.lra.toFixed(0)}`, tone: "warn" });
      return { ...t, distance, reasons };
    })
    .filter((t) => t.reasons.length > 0)
    .sort((a, b) => {
      const severity = (r: Reason[]) => (r.some((x) => x.tone === "neg") ? 1 : 0);
      return severity(b.reasons) - severity(a.reasons) || b.distance - a.distance;
    });

  return (
    <div className="flex flex-col gap-3">
      <KpiGrid cols={5}>
        <Kpi label="Waiting to process" value={queued} />
        <Kpi label="Processing now" value={running} />
        <Kpi label="Failed" value={broken} tone={broken ? "neg" : undefined} />
        <Kpi label="Worker jobs stale" value={stale} tone={stale ? "warn" : undefined} sub="past three missed runs" />
        <Kpi label="Clearance" value={clearance ?? "unreadable"} tone={clearance === null ? "neg" : undefined} sub="version counter" />
      </KpiGrid>

      <Section title="Switches">
        <div className="px-4 py-1">
          {SETTING_KEYS.map((key) => {
            const paused = settings[key];
            const s = switchLabel(key);
            return (
              <div key={key} className="adm-readout">
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex flex-wrap items-baseline gap-2">
                    <span className="text-sm">{s.label}</span>
                    <span className="adm-faint adm-num text-[0.62rem]">{key}</span>
                  </span>
                  <span className="adm-faint text-xs">{s.blurb}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <Pill tone={paused ? "neg" : "pos"}>{paused ? "paused" : "running"}</Pill>
                  {canOps && (
                    <ActionButton
                      action={toggleSettingAction}
                      fields={{ key, value: paused ? "false" : "true" }}
                      variant={paused ? "pos" : "danger"}
                      pendingLabel="..."
                    >
                      {paused ? "Resume" : "Pause"}
                    </ActionButton>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      </Section>

      <Section title="Processing jobs">
        {audioJobs.length === 0 ? (
          <AdminEmpty>Nothing has been through processing yet.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Job</th>
                  <th>File</th>
                  <th>State</th>
                  <th className="num">Attempts</th>
                  <th>Age</th>
                  <th>Error</th>
                  {canLibrary && <th />}
                </tr>
              </thead>
              <tbody>
                {audioJobs.map((j) => (
                  <tr key={j.id}>
                    <td className="adm-num whitespace-nowrap">{j.kind}</td>
                    <td className="max-w-[20rem] truncate">
                      {j.track ? (
                        <Link href={`/admin/tracks/${j.track.id}`} className="adm-link">
                          {j.track.title}
                        </Link>
                      ) : (
                        <span className="adm-faint adm-num text-[0.7rem]">{j.sourceKey ?? "-"}</span>
                      )}
                    </td>
                    <td>
                      <Pill tone={JOB_TONE[j.state]}>{j.state.toLowerCase()}</Pill>
                      {j.deterministic && (
                        <span className="ml-2">
                          <Pill tone="neg" title="Retrying fails identically. Fix the source, then requeue.">
                            deterministic
                          </Pill>
                        </span>
                      )}
                    </td>
                    <td className="num">{j.attempts}</td>
                    <td className="adm-faint whitespace-nowrap text-[0.7rem]">{ago(now - j.createdAt.getTime())}</td>
                    <td className="adm-neg max-w-[22rem] truncate text-[0.7rem]" title={j.error ?? ""}>
                      {j.error ?? ""}
                    </td>
                    {canLibrary && (
                      <td>
                        <div className="flex gap-2">
                          {(j.state === "FAILED" || j.state === "QUARANTINED") && (
                            <ActionButton action={requeueJobAction} fields={{ id: j.id }} pendingLabel="...">
                              Requeue
                            </ActionButton>
                          )}
                          {(j.state === "QUEUED" || j.state === "QUARANTINED") && (
                            <ActionButton action={cancelJobAction} fields={{ id: j.id }} variant="danger" pendingLabel="...">
                              Cancel
                            </ActionButton>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <details>
          <summary className="adm-link cursor-pointer px-4 py-2 text-xs">
            Worker heartbeat ({workerJobs.length} jobs, {failures24} failures in 24h)
          </summary>
          {workerJobs.length === 0 ? (
            <AdminEmpty>No job runs recorded. The worker has not checked in.</AdminEmpty>
          ) : (
            <TableWrap>
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Job</th>
                    <th>Last run</th>
                    <th>Age</th>
                    <th>Status</th>
                    <th className="num">ms</th>
                    <th className="num">Recent fails</th>
                    <th>Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {workerJobs.map((j) => {
                    const at = (j.finishedAt ?? j.startedAt).getTime();
                    const jStale = isStale(j);
                    return (
                      <tr key={j.job}>
                        <td className="adm-num whitespace-nowrap">{j.job}</td>
                        <td className="adm-num adm-dim whitespace-nowrap">
                          {formatStationTime(j.startedAt, station.timezone, "datetime")}
                        </td>
                        <td className={`whitespace-nowrap ${jStale ? "adm-warn" : "adm-dim"}`}>{ago(now - at)}</td>
                        <td>
                          {jStale ? (
                            <Pill tone="warn">stale</Pill>
                          ) : j.ok === false ? (
                            <Pill tone="neg">failed</Pill>
                          ) : j.finishedAt === null ? (
                            <Pill>running</Pill>
                          ) : (
                            <Pill tone="pos">ok</Pill>
                          )}
                        </td>
                        <td className="num adm-dim">{j.ms ?? ""}</td>
                        <td className="num">{failed.get(j.job) ?? 0}</td>
                        <td className="adm-faint max-w-[24rem] truncate text-[0.7rem]" title={j.detail ?? ""}>
                          {summarize(j.detail)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableWrap>
          )}
        </details>
      </Section>

      <Section
        title="Schedule building"
        action={
          <Link href="/admin/engine/log" className="adm-link text-xs">
            Raw hour log
          </Link>
        }
      >
        <div className="px-4 py-1">
          <div className="adm-readout">
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm">Build ahead</span>
              <span className="adm-faint text-xs">Extend the log past its current end. The worker runs this every minute.</span>
            </span>
            {canLog && (
              <ActionForm action={compileHorizonAction} className="flex shrink-0 flex-wrap items-end gap-2">
                <Field label="Hours">
                  <input
                    name="hours"
                    type="number"
                    min={1}
                    max={48}
                    placeholder={String(station.logHorizonHours)}
                    className="adm-input w-20"
                  />
                </Field>
                <AdmSubmit variant="primary" pendingLabel="Building...">
                  Build
                </AdmSubmit>
              </ActionForm>
            )}
          </div>
          <div className="adm-readout">
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm">Rebuild an hour</span>
              <span className="adm-faint text-xs">Rebuild one hour from the current library and history. Same inputs, same result.</span>
            </span>
            {canLog && (
              <ActionForm action={recompileHourAction} className="flex shrink-0 flex-wrap items-end gap-2">
                <Field label="Hour">
                  <input
                    name="hourKey"
                    defaultValue={currentHourKey}
                    pattern="\d{4}-\d{2}-\d{2}T\d{2}"
                    required
                    className="adm-input adm-num w-36"
                  />
                </Field>
                <AdmSubmit pendingLabel="Rebuilding...">Rebuild</AdmSubmit>
              </ActionForm>
            )}
          </div>
          <div className="adm-readout">
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm">Send an hour to listeners</span>
              <span className="adm-faint text-xs">Write the hour&apos;s manifest so players pick it up.</span>
            </span>
            {canLog && (
              <ActionForm action={publishHourAction} className="flex shrink-0 flex-wrap items-end gap-2">
                <Field label="Hour">
                  <input
                    name="hourKey"
                    defaultValue={currentHourKey}
                    pattern="\d{4}-\d{2}-\d{2}T\d{2}"
                    required
                    className="adm-input adm-num w-36"
                  />
                </Field>
                <AdmSubmit pendingLabel="Sending...">Send</AdmSubmit>
              </ActionForm>
            )}
          </div>
          <div className="adm-readout">
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm">Re-check what may air</span>
              <span className="adm-faint text-xs">
                Players re-check the cleared list within ten seconds. Taking a track off air does this by itself.
              </span>
            </span>
            {canOps && (
              <ActionButton action={bumpClearanceAction} pendingLabel="..." className="shrink-0">
                Re-check
              </ActionButton>
            )}
          </div>
        </div>
      </Section>

      <Section
        title="Loudness outliers"
        action={
          <span className="adm-faint adm-num text-xs">
            target {lufsTarget} LUFS, ceiling {truePeakDbtp} dBTP
          </span>
        }
      >
        {flagged.length === 0 ? (
          <AdminEmpty>Everything rendered is on target.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Kind</th>
                  <th>Rotation</th>
                  <th className="num">LUFS</th>
                  <th className="num">Off</th>
                  <th className="num">TP</th>
                  <th className="num">LRA</th>
                  <th className="num">Gain</th>
                  <th>Flags</th>
                  <th>State</th>
                  {canLibrary && <th />}
                </tr>
              </thead>
              <tbody>
                {flagged.map((t) => (
                  <tr key={t.id}>
                    <td className="max-w-[20rem]">
                      <Link href={`/admin/tracks/${t.id}`} className="adm-link truncate">
                        {t.title}
                      </Link>
                      {t.qcNote && <div className="adm-faint truncate text-[0.66rem]">{t.qcNote}</div>}
                    </td>
                    <td className="adm-dim whitespace-nowrap">{kindLabel(t.kind)}</td>
                    <td className="adm-dim">{rotation(t.category)?.label ?? ""}</td>
                    <td className="num">
                      <Fixed value={t.lufsIntegrated} />
                    </td>
                    <td className="num adm-warn">{t.distance ? t.distance.toFixed(1) : ""}</td>
                    <td className={`num ${t.truePeakDb !== null && t.truePeakDb > truePeakDbtp ? "adm-neg" : ""}`}>
                      <Fixed value={t.truePeakDb} />
                    </td>
                    <td className="num adm-dim">
                      <Fixed value={t.lra} digits={0} />
                    </td>
                    <td className="num adm-dim">
                      <Fixed value={t.playoutGainDb} digits={2} />
                    </td>
                    <td>
                      <div className="flex flex-wrap gap-1">
                        {t.reasons.map((r) => (
                          <Pill key={r.label} tone={r.tone}>
                            {r.label}
                          </Pill>
                        ))}
                      </div>
                    </td>
                    <td>
                      <State state={t.state} />
                    </td>
                    {canLibrary && (
                      <td>
                        <ActionButton
                          action={rerenderTrackAction}
                          fields={{ id: t.id }}
                          pendingLabel="..."
                          title={t.masterKey ? "Queue a re-process from the stored master." : "No master to re-process from."}
                        >
                          Re-process
                        </ActionButton>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section title="Audit log">
        {audits.length === 0 ? (
          <AdminEmpty>Nothing audited yet.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {audits.map((a) => (
                  <tr key={a.id}>
                    <td className="adm-num adm-dim whitespace-nowrap">
                      {formatStationTime(a.createdAt, station.timezone, "datetime")}
                    </td>
                    <td className="adm-dim max-w-[10rem] truncate" title={a.actorId ?? ""}>
                      {a.actorName ?? a.actorId ?? "system"}
                    </td>
                    <td className="adm-num">{a.action}</td>
                    <td className="adm-faint max-w-[32rem] truncate text-[0.7rem]" title={a.detail ?? ""}>
                      {summarize(a.detail, 200)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>
    </div>
  );
}
