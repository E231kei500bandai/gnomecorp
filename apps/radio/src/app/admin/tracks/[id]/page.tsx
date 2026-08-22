import Link from "next/link";
import { notFound } from "next/navigation";
import { getBucket } from "@gnomecorp/bucket";
import { prisma } from "@/lib/db";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { loadStation } from "@/lib/radio/station";
import { AssetKind, type TrackState } from "@/generated/prisma/enums";
import { kindLabel, rotation, trackState } from "@/lib/plain";
import { WaveformEditor } from "@/components/admin/waveform";
import { AuditionButton } from "@/components/admin/audition";
import { ActionButton, ActionForm, AdmSubmit, Check, Field } from "@/components/admin/forms";
import {
  AdminEmpty,
  Dur,
  Fixed,
  Pill,
  Section,
  State,
  TableWrap,
  ago,
  formatStationTime,
} from "@/components/admin/ui";
import {
  decideReviewAction,
  pullTrackAction,
  rerenderTrackAction,
  restoreTrackAction,
  setTrackStateAction,
  updateMarkersAction,
  updateTrackAction,
} from "../../actions";
import { LISTEN_STATES, needsListenWhere } from "../../music/attention";

export const dynamic = "force-dynamic";

/**
 * The track page, one per asset of any kind. Top to bottom it follows the
 * operator's sitting: hear it, mark it, say how it plays, see how it has
 * played, and only then the take-down and the machinery.
 *
 * Every field updateTrackAction reads must be present in the one save form,
 * visible or hidden, because the action treats an absent field as cleared.
 */

/** States an operator may set by hand. Pull and hold go through their own
 *  control, which bumps clearance so the change lands on air within a poll. */
const SETTABLE: TrackState[] = ["DRAFT", "PENDING_REVIEW", "APPROVED", "READY", "IN_ROTATION", "RESTING", "RETIRED"];

const DAY = 86_400_000;

function plainWhen(at: Date, tz: string, now: Date): string {
  const dayOf = (d: Date) => formatStationTime(d, tz, "date");
  const day = dayOf(at);
  const time = formatStationTime(at, tz, "time");
  if (day === dayOf(now)) return `Today ${time}`;
  if (day === dayOf(new Date(now.getTime() - DAY))) return `Yesterday ${time}`;
  if (day === dayOf(new Date(now.getTime() + DAY))) return `Tomorrow ${time}`;
  return formatStationTime(at, tz, "minute");
}

export default async function TrackPage(props: { params: Promise<{ id: string }> }) {
  const user = await requireArea("library");
  const { id } = await props.params;
  const ctx = await loadStation({});
  const tz = ctx.station.timezone;
  const canWrite = can(user.role, "library", "write");
  const canReview = can(user.role, "review", "write");
  const now = new Date();

  const track = await prisma.track.findUnique({
    where: { id },
    include: {
      artist: { select: { id: true, creditName: true } },
      submissions: { orderBy: { createdAt: "desc" }, take: 1 },
      audioJobs: { orderBy: { createdAt: "desc" }, take: 5 },
    },
  });
  if (!track || track.stationId !== ctx.station.id) notFound();

  const bucket = getBucket();
  const airKey = track.airOpusKey ?? track.airAacKey;
  const [audioUrl, peaksUrl, spins, scheduled, paired, nextWaiting, waitingCount] = await Promise.all([
    airKey ? bucket.presignGet(airKey).catch(() => null) : null,
    track.peaksKey ? bucket.presignGet(track.peaksKey).catch(() => null) : null,
    prisma.spin.findMany({ where: { trackId: id }, orderBy: { airedAt: "desc" }, take: 15 }),
    prisma.logItem.findMany({
      where: { trackId: id, startAt: { gte: now }, droppedAt: null },
      orderBy: { startAt: "asc" },
      take: 3,
    }),
    track.pairedTrackId
      ? prisma.track.findUnique({ where: { id: track.pairedTrackId }, select: { id: true, title: true } })
      : null,
    prisma.track.findFirst({
      where: { ...needsListenWhere(ctx.station.id), id: { not: id } },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    }),
    prisma.track.count({ where: needsListenWhere(ctx.station.id) }),
  ]);

  const music = track.kind === "MUSIC";
  const needsListen = LISTEN_STATES.includes(track.state);
  const credit = track.onAirCreditName || track.artist?.creditName || "";
  const subtitle = [music ? "" : kindLabel(track.kind), credit].filter(Boolean).join(" - ");
  const offAir = track.state === "PULLED" || track.state === "RIGHTS_HOLD";

  /** Rotation word for a category row, falling back to the row's own name. */
  const rotationWord = (code: string) => {
    const r = rotation(code);
    return r && r.label !== code ? r.label : (ctx.categoryByCode.get(code)?.name ?? code);
  };
  const defaultRotation =
    track.category ?? (ctx.categories.find((c) => c.code === "NEW")?.code ?? ctx.categories[0]?.code ?? "");

  return (
    <div className="flex flex-col gap-3">
      <div className="py-1">
        <Link href={music ? "/admin/music" : "/admin/voice"} className="adm-link text-xs">
          {music ? "Music" : "Voice"}
        </Link>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <span className="[&_button]:h-10 [&_button]:w-10 [&_button]:justify-center [&_button]:text-lg">
          <AuditionButton trackId={track.id} disabled={!airKey} />
        </span>
        <div className="min-w-0">
          <h1 className="truncate text-lg font-semibold">{track.title}</h1>
          {subtitle && <div className="adm-dim truncate text-xs">{subtitle}</div>}
        </div>
        <State state={track.state} />
        {needsListen && canReview && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <ActionForm action={decideReviewAction} className="flex flex-wrap items-center gap-2">
              <input type="hidden" name="id" value={track.id} />
              <input type="hidden" name="decision" value="approve" />
              {music ? (
                <select name="category" defaultValue={defaultRotation} className="adm-select">
                  {ctx.categories.map((c) => (
                    <option key={c.code} value={c.code}>
                      {rotationWord(c.code)}
                    </option>
                  ))}
                </select>
              ) : (
                <input type="hidden" name="category" value={track.category ?? ""} />
              )}
              <AdmSubmit variant="primary" pendingLabel="Putting it in...">
                {music ? "Sounds good, put it in rotation" : "Sounds good, put it on air"}
              </AdmSubmit>
            </ActionForm>
            <details>
              <summary className="adm-btn cursor-pointer list-none">Reject...</summary>
              <ActionForm action={decideReviewAction} className="mt-2 flex flex-wrap items-end gap-2">
                <input type="hidden" name="id" value={track.id} />
                <Field label="Why?">
                  <input name="note" className="adm-input w-64" required autoComplete="off" />
                </Field>
                <button type="submit" name="decision" value="changes" className="adm-btn">
                  Send back for a fix
                </button>
                <button type="submit" name="decision" value="reject" className="adm-btn adm-btn-danger">
                  Reject
                </button>
              </ActionForm>
            </details>
          </div>
        )}
      </div>

      {track.pulledReason && (
        <div className="adm-card adm-neg p-3 text-xs">
          {track.state === "PULLED" ? "Taken off air" : "On hold"}
          {track.pulledAt ? ` ${plainWhen(track.pulledAt, tz, now)}` : ""}: {track.pulledReason}
        </div>
      )}

      <Section
        title="Listen"
        bare
        action={
          nextWaiting &&
          waitingCount > 0 && (
            <Link href={`/admin/tracks/${nextWaiting.id}`} className="adm-link text-xs">
              Next waiting for a listen ({waitingCount})
            </Link>
          )
        }
      >
        <div className="adm-card p-3">
          <WaveformEditor
            trackId={track.id}
            durationMs={track.durationMs ?? 0}
            peaksUrl={peaksUrl}
            audioUrl={audioUrl}
            initial={{
              cueInMs: track.cueInMs,
              introMs: track.introMs,
              outroMs: track.outroMs,
              cueOutMs: track.cueOutMs,
            }}
            endType={track.endType}
            coldIntro={track.coldIntro}
            action={updateMarkersAction}
            readOnly={!canWrite}
          />
        </div>
      </Section>

      {canWrite && (
        <Section title="How it plays" bare>
          <ActionForm action={updateTrackAction} className="adm-card flex flex-col gap-3 p-4">
            <input type="hidden" name="id" value={track.id} />
            {music ? (
              <input type="hidden" name="kind" value={track.kind} />
            ) : (
              <input type="hidden" name="category" value={track.category ?? ""} />
            )}

            <div className="flex flex-wrap items-end gap-3">
              {music ? (
                <Field label="Rotation">
                  <select name="category" defaultValue={track.category ?? ""} className="adm-select">
                    <option value="">None</option>
                    {ctx.categories.map((c) => {
                      const r = rotation(c.code);
                      const word = rotationWord(c.code);
                      return (
                        <option key={c.code} value={c.code}>
                          {r?.blurb ? `${word} - ${r.blurb.toLowerCase()}` : word}
                        </option>
                      );
                    })}
                  </select>
                </Field>
              ) : (
                <>
                  <Field label="What it is">
                    <select name="kind" defaultValue={track.kind} className="adm-select">
                      {Object.values(AssetKind).map((k) => (
                        <option key={k} value={k}>
                          {kindLabel(k)}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Pool tag" hint="Steps in a sound that ask for talk draw from this pool.">
                    <input name="poolTag" defaultValue={track.poolTag ?? ""} className="adm-input w-32" />
                  </Field>
                </>
              )}
              <Field label="On-air credit" hint="What the now-playing card shows.">
                <input name="onAirCreditName" defaultValue={track.onAirCreditName} className="adm-input w-48" />
              </Field>
              <Field label="Energy">
                <div className="flex items-center gap-2">
                  <span className="adm-faint text-xs">Calm</span>
                  <input
                    name="energy"
                    type="number"
                    min={1}
                    max={10}
                    defaultValue={track.energy ?? ""}
                    className="adm-input w-16 text-right"
                  />
                  <span className="adm-faint text-xs">Wild</span>
                </div>
              </Field>
            </div>

            <details>
              <summary className="adm-link cursor-pointer text-xs">More</summary>
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Field label="Title" className="col-span-2">
                  <input name="title" defaultValue={track.title} className="adm-input" required />
                </Field>
                {music && (
                  <Field label="Pool tag" hint="Steps in a sound that ask for a pool draw from this tag.">
                    <input name="poolTag" defaultValue={track.poolTag ?? ""} className="adm-input" />
                  </Field>
                )}
                <Field label="Era">
                  <input name="era" defaultValue={track.era ?? ""} className="adm-input" />
                </Field>
                <Field label="Mood" hint="Comma separated words.">
                  <input name="mood" defaultValue={track.mood.join(", ")} className="adm-input" />
                </Field>
                <Field label="Weight" hint="How often it wins the draw inside its rotation. 100 is normal.">
                  <input name="weight" type="number" min={1} max={1000} defaultValue={track.weight} className="adm-input" />
                </Field>
                <Field label="Play from hour" hint="Station-local hour, 0 to 23. Both ends or neither.">
                  <input
                    name="daypartStart"
                    type="number"
                    min={0}
                    max={23}
                    defaultValue={track.daypartStart ?? ""}
                    className="adm-input"
                  />
                </Field>
                <Field label="Play until hour">
                  <input
                    name="daypartEnd"
                    type="number"
                    min={0}
                    max={23}
                    defaultValue={track.daypartEnd ?? ""}
                    className="adm-input"
                  />
                </Field>
                <Field label="Artist spacing key" hint="Blank works it out from the credit.">
                  <input name="separationArtistKey" defaultValue={track.separationArtistKey} className="adm-input" />
                </Field>
                <Field label="Title spacing key" hint="Blank works it out from the title.">
                  <input name="separationTitleKey" defaultValue={track.separationTitleKey} className="adm-input" />
                </Field>
                <Field label="Intro for song" hint="Song intros only: the id of the song this fronts.">
                  <input name="pairedTrackId" defaultValue={track.pairedTrackId ?? ""} className="adm-input" />
                </Field>
                <Field
                  label="Named players"
                  hint="Minecraft UUIDs named in the content, comma separated."
                  className="col-span-2"
                >
                  <input name="namedPlayerUuids" defaultValue={track.namedPlayerUuids.join(", ")} className="adm-input" />
                </Field>
                <Field label="Notes" className="col-span-2 sm:col-span-4">
                  <textarea name="notes" defaultValue={track.notes ?? ""} rows={2} className="adm-textarea w-full" />
                </Field>
                <Field label="Review note" className="col-span-2 sm:col-span-4">
                  <input name="qcNote" defaultValue={track.qcNote ?? ""} className="adm-input" />
                </Field>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-4">
                <Check name="requestable" label="Requestable" defaultChecked={track.requestable} />
                <Check
                  name="isSatirical"
                  label="Satirical"
                  defaultChecked={track.isSatirical}
                  hint="Forces the on-air disclosure line."
                />
              </div>
            </details>

            <div className="flex items-center gap-2">
              <AdmSubmit pendingLabel="Saving...">Save</AdmSubmit>
            </div>
          </ActionForm>
        </Section>
      )}

      {paired && (
        <span className="adm-faint text-xs">
          Fronts{" "}
          <Link href={`/admin/tracks/${paired.id}`} className="adm-link">
            {paired.title}
          </Link>
        </span>
      )}

      <Section title="History" action={<span className="adm-faint text-xs">{track.playCount} plays</span>}>
        {scheduled.length === 0 && spins.length === 0 ? (
          <AdminEmpty>Never played.</AdminEmpty>
        ) : (
          <div className="px-4 py-1">
            {scheduled.map((l) => (
              <div key={l.id} className="adm-readout">
                <span className="adm-dim text-sm">Coming up</span>
                <span className="adm-num text-xs">{plainWhen(l.startAt, tz, now)}</span>
              </div>
            ))}
            {spins.map((s) => (
              <div key={s.id} className="adm-readout">
                <span className="text-sm">{plainWhen(s.airedAt, tz, now)}</span>
                <span className="adm-faint text-xs">
                  {s.listeners === 1 ? "1 listener" : `${s.listeners} listeners`}
                </span>
              </div>
            ))}
          </div>
        )}
      </Section>

      {canWrite && (
        <div className="adm-card p-3">
          {offAir ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-sm">{track.state === "PULLED" ? "It is off air." : "It is on hold."}</span>
              <ActionButton action={restoreTrackAction} fields={{ id: track.id }} variant="pos">
                Put it back on air
              </ActionButton>
            </div>
          ) : (
            <details>
              <summary className="adm-link cursor-pointer text-sm">Take off air...</summary>
              <ActionForm action={pullTrackAction} className="mt-2 flex flex-wrap items-end gap-2">
                <input type="hidden" name="id" value={track.id} />
                <Field label="Why?" hint="Kept on the track and in the log.">
                  <input name="reason" className="adm-input w-72" required autoComplete="off" />
                </Field>
                <Field label="How">
                  <select name="mode" defaultValue="pull" className="adm-select">
                    <option value="pull">Take down</option>
                    <option value="hold">Hold while I check</option>
                  </select>
                </Field>
                <AdmSubmit variant="danger" pendingLabel="Taking it off...">
                  Take off air
                </AdmSubmit>
              </ActionForm>
              <p className="adm-faint mt-1 text-xs">It stops playing for everyone within a few seconds.</p>
            </details>
          )}
        </div>
      )}

      <details className="adm-card">
        <summary className="adm-panel-head adm-link cursor-pointer text-sm">Technical</summary>
        <div className="flex flex-col gap-3 px-4 py-3">
          <TableWrap>
            <table className="adm-table">
              <tbody>
                <tr>
                  <td>Duration</td>
                  <td className="num">
                    <Dur ms={track.durationMs} />
                  </td>
                  <td>Source</td>
                  <td className="adm-num adm-dim">
                    {track.sourceContainer ?? "?"} / {track.sourceCodec ?? "?"}
                  </td>
                </tr>
                <tr>
                  <td>Integrated loudness</td>
                  <td className="num">
                    <Fixed value={track.lufsIntegrated} suffix=" LUFS" />
                  </td>
                  <td>Target</td>
                  <td className="num adm-dim">{ctx.station.lufsTarget.toFixed(1)} LUFS</td>
                </tr>
                <tr>
                  <td>True peak</td>
                  <td className={`num ${track.truePeakDb !== null && track.truePeakDb > ctx.station.truePeakDbtp ? "adm-neg" : ""}`}>
                    <Fixed value={track.truePeakDb} suffix=" dBTP" />
                  </td>
                  <td>Ceiling</td>
                  <td className="num adm-dim">{ctx.station.truePeakDbtp.toFixed(1)} dBTP</td>
                </tr>
                <tr>
                  <td>Loudness range</td>
                  <td className="num">
                    <Fixed value={track.lra} suffix=" LU" />
                  </td>
                  <td>Playout gain</td>
                  <td className="num">
                    <Fixed value={track.playoutGainDb} digits={2} suffix=" dB" />
                    {track.playoutGainClamped && (
                      <span className="ml-2">
                        <Pill tone="warn">clamped</Pill>
                      </span>
                    )}
                  </td>
                </tr>
                <tr>
                  <td>Linear mode</td>
                  <td>{track.loudnormLinearHeld ? <Pill tone="pos">held</Pill> : <Pill tone="neg">fell back</Pill>}</td>
                  <td>Clipping</td>
                  <td>{track.clipped ? <Pill tone="neg">clipped</Pill> : <Pill tone="pos">clean</Pill>}</td>
                </tr>
                <tr>
                  <td>Markers checked</td>
                  <td className="adm-dim" colSpan={3}>
                    {track.markersVerifiedAt
                      ? plainWhen(track.markersVerifiedAt, tz, now)
                      : "not yet; the numbers are the detector's guess"}
                  </td>
                </tr>
                <tr>
                  <td>Render tool</td>
                  <td className="adm-num adm-dim text-[0.7rem]" colSpan={3}>
                    {track.renderToolVersion ?? "not rendered"}
                  </td>
                </tr>
                <tr>
                  <td>Objects</td>
                  <td className="adm-num adm-faint text-[0.66rem]" colSpan={3}>
                    <div>master {track.masterKey ?? "none"}</div>
                    <div>opus {track.airOpusKey ?? "none"}</div>
                    <div>aac {track.airAacKey ?? "none"}</div>
                    <div>peaks {track.peaksKey ?? "none"}</div>
                  </td>
                </tr>
                <tr>
                  <td>Track id</td>
                  <td className="adm-num adm-faint text-[0.66rem]" colSpan={3}>
                    {track.id}
                  </td>
                </tr>
              </tbody>
            </table>
          </TableWrap>

          {track.audioJobs.length > 0 && (
            <TableWrap>
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Job</th>
                    <th>State</th>
                    <th className="num">Attempts</th>
                    <th>Created</th>
                    <th>Error</th>
                  </tr>
                </thead>
                <tbody>
                  {track.audioJobs.map((j) => (
                    <tr key={j.id}>
                      <td className="adm-num">{j.kind}</td>
                      <td>{j.state.toLowerCase()}</td>
                      <td className="num">{j.attempts}</td>
                      <td className="adm-faint text-[0.7rem]">{ago(now.getTime() - j.createdAt.getTime())}</td>
                      <td className="adm-neg max-w-[24rem] truncate text-[0.7rem]" title={j.error ?? ""}>
                        {j.error ?? ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}

          {canWrite && (
            <div className="flex flex-wrap items-end gap-4">
              <ActionButton
                action={rerenderTrackAction}
                fields={{ id: track.id }}
                title="Runs the audio processing again from the stored original."
              >
                Re-process the audio
              </ActionButton>
              {!offAir && (
                <ActionForm action={setTrackStateAction}>
                  <input type="hidden" name="id" value={track.id} />
                  <Field label="Set state by hand">
                    <select name="state" defaultValue={track.state} className="adm-select">
                      {SETTABLE.map((s) => (
                        <option key={s} value={s}>
                          {trackState(s).label}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <AdmSubmit pendingLabel="...">Set</AdmSubmit>
                </ActionForm>
              )}
            </div>
          )}

          {track.submissions[0] && (
            <details className="text-xs">
              <summary className="adm-link cursor-pointer">
                Rights answers, warranted {formatStationTime(track.submissions[0].createdAt, tz)}
              </summary>
              <pre className="adm-dim mt-2 overflow-x-auto text-[0.66rem]">
                {JSON.stringify(track.submissions[0].answers, null, 2)}
              </pre>
            </details>
          )}
        </div>
      </details>
    </div>
  );
}
