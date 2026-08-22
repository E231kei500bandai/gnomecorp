import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { loadStation } from "@/lib/radio/station";
import { addHours, hourKeyOf, hourKeyStart, stationDowHour } from "@/lib/radio/time";
import { ActionButton, ActionForm, AdmSubmit, Field } from "@/components/admin/forms";
import {
  AdminEmpty,
  Dur,
  Kpi,
  KpiGrid,
  KindPill,
  Pill,
  Section,
  TableWrap,
  formatStationTime,
  kindColour,
  timecode,
} from "@/components/admin/ui";
import { compileHorizonAction, dropItemAction, pinItemAction, publishHourAction, recompileHourAction } from "../../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Hour log" };

/**
 * The compiled log, one hour at a time. This is the one page outside the engine
 * panel where engine vocabulary is allowed on screen.
 *
 * Two things here are worth more than the item list. The first is the hole count
 * with its blocking rule, which is the operator's only signal that a category is
 * too small; the compiler deliberately refuses to substitute at random precisely
 * so this number exists. The second is the seam check: every item carries an
 * absolute start, so a gap or an overlap between consecutive rows is a real
 * defect a listener would hear, and it is invisible in any view that only shows
 * durations.
 */

/** Anything under this is rounding on a millisecond-precision timestamp. */
const GAP_TOLERANCE_MS = 1;

function one(sp: Record<string, string | string[] | undefined>, key: string): string {
  const v = sp[key];
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

export default async function EngineLogPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireArea("log");
  const ctx = await loadStation({});
  const station = ctx.station;
  const canWrite = can(user.role, "log", "write");
  const sp = await searchParams;

  const now = new Date();
  const asked = one(sp, "hour");
  const hourKey = /^\d{4}-\d{2}-\d{2}T\d{2}$/.test(asked) ? asked : hourKeyOf(now);
  const hourStart = hourKeyStart(hourKey);
  const { dow, hour } = stationDowHour(station.timezone, hourStart);

  const [items, slot, holesAhead] = await Promise.all([
    prisma.logItem.findMany({
      where: { stationId: station.id, hourKey },
      orderBy: { ordinal: "asc" },
      include: {
        track: { select: { id: true, title: true, onAirCreditName: true, artist: { select: { creditName: true } } } },
        talkover: { select: { id: true, title: true } },
      },
    }),
    prisma.gridSlot.findUnique({
      where: { stationId_dow_hour: { stationId: station.id, dow, hour } },
      include: { clock: { select: { name: true, active: true } } },
    }),
    prisma.logItem.count({
      where: { stationId: station.id, unscheduledReason: { not: null }, startAt: { gte: now } },
    }),
  ]);

  const live = items.filter((i) => i.droppedAt === null);
  // Counted here rather than in SQL: comparing one column against another needs a
  // field reference, and the rows are already loaded.
  const unpublished = items.filter((i) => i.publishedVersion === null || i.publishedVersion < i.version).length;
  const holes = items.filter((i) => i.unscheduledReason !== null).length;
  const talkovers = live.filter((i) => i.talkoverTrackId !== null).length;
  const music = live.filter((i) => i.kind === "MUSIC").length;
  const runMs = live.length
    ? live[live.length - 1].startAt.getTime() + live[live.length - 1].durationMs - live[0].startAt.getTime()
    : 0;

  // Gaps and overlaps between consecutive live items. Both are audible.
  const seams = new Map<string, number>();
  for (let i = 1; i < live.length; i++) {
    const prevEnd = live[i - 1].startAt.getTime() + live[i - 1].durationMs;
    const delta = live[i].startAt.getTime() - prevEnd;
    if (Math.abs(delta) > GAP_TOLERANCE_MS) seams.set(live[i].id, delta);
  }

  const hourLink = (n: number) => `/admin/engine/log?hour=${addHours(hourKey, n)}`;
  const nearby = Array.from({ length: station.logHorizonHours + 1 }, (_, i) => addHours(hourKeyOf(now), i));

  return (
    <div className="flex flex-col gap-1">
      <p className="adm-faint text-xs">
        The raw hour log. The <Link href="/admin" className="adm-link">On Air</Link> page is the friendly view.
      </p>

      <div className="flex flex-wrap items-center gap-2 py-1">
        <Link href={hourLink(-1)} className="adm-btn">
          Prev
        </Link>
        <span className="adm-num text-sm font-semibold">{hourKey}</span>
        <span className="adm-faint text-xs">
          {formatStationTime(hourStart, station.timezone, "datetime")} {station.timezone}
        </span>
        <Link href={hourLink(1)} className="adm-btn">
          Next
        </Link>
        <Link href="/admin/engine/log" className="adm-btn">
          Now
        </Link>
        <span className="adm-faint ml-2 flex flex-wrap gap-1 text-[0.66rem]" title="Hours inside the horizon">
          {nearby.map((h) => (
            <Link key={h} href={`/admin/engine/log?hour=${h}`} className={`adm-num px-1 ${h === hourKey ? "adm-link" : ""}`}>
              {h.slice(11)}
            </Link>
          ))}
        </span>
      </div>

      <KpiGrid cols={6}>
        <Kpi label="Items" value={live.length} sub={items.length !== live.length ? `${items.length - live.length} dropped` : undefined} />
        <Kpi label="Runs" value={timecode(runMs)} sub="hours are not forced to land on 60" />
        <Kpi label="Holes" value={holes} tone={holes ? "warn" : undefined} />
        <Kpi label="Seams" value={seams.size} tone={seams.size ? "neg" : undefined} sub="gap or overlap" />
        <Kpi label="Talkovers" value={`${talkovers} / ${music}`} sub="over music items" />
        <Kpi
          label="Clock"
          value={slot?.clock.name ?? "none"}
          tone={slot ? (slot.clock.active ? undefined : "warn") : "warn"}
        />
      </KpiGrid>

      {canWrite && (
        <div className="flex flex-wrap items-end gap-3">
          <ActionButton
            action={recompileHourAction}
            fields={{ hourKey }}
            variant="primary"
            pendingLabel="Compiling..."
            title="Rebuilds this hour against the current library and history. Deterministic, so the same inputs reproduce the same log."
          >
            Recompile {hourKey}
          </ActionButton>
          <ActionButton action={publishHourAction} fields={{ hourKey }} pendingLabel="Publishing...">
            Publish hour
          </ActionButton>
          <ActionForm action={compileHorizonAction}>
            <Field label="Compile horizon">
              <input name="hours" type="number" min={1} max={48} placeholder={String(station.logHorizonHours)} className="adm-input w-20" />
            </Field>
            <AdmSubmit pendingLabel="Compiling...">Run</AdmSubmit>
          </ActionForm>
          {unpublished > 0 && <Pill tone="warn">{unpublished} rows behind the published manifest</Pill>}
          {holesAhead > 0 && (
            <Link href="/admin/schedule" className="adm-link text-xs">
              {holesAhead} unfilled positions ahead
            </Link>
          )}
        </div>
      )}

      <Section title="Log">
        {items.length === 0 ? (
          <AdminEmpty>Nothing compiled for this hour.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th className="num">#</th>
                  <th>Start</th>
                  <th>Kind</th>
                  <th>Item</th>
                  <th>Talkover</th>
                  <th className="num">Length</th>
                  <th className="num">Seq</th>
                  <th>Flags</th>
                  {canWrite && <th />}
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const seam = seams.get(item.id);
                  const credit = item.track?.onAirCreditName || item.track?.artist?.creditName || "";
                  const past = item.startAt.getTime() + item.durationMs < now.getTime();
                  return (
                    <tr
                      key={item.id}
                      style={{ borderLeft: `3px solid ${kindColour(item.kind)}`, opacity: item.droppedAt ? 0.45 : past ? 0.7 : 1 }}
                    >
                      <td className="num adm-faint">{item.ordinal}</td>
                      <td className="adm-num whitespace-nowrap">
                        {formatStationTime(item.startAt, station.timezone, "second")}
                      </td>
                      <td>
                        <KindPill kind={item.kind} />
                      </td>
                      <td className="max-w-[24rem]">
                        {item.track ? (
                          <Link href={`/admin/tracks/${item.track.id}`} className="adm-link truncate">
                            {item.track.title}
                          </Link>
                        ) : item.spotUnitSeconds ? (
                          <span className="adm-dim">sponsor slot, resolved per listener</span>
                        ) : (
                          <span className="adm-neg">{item.unscheduledReason ?? "no asset"}</span>
                        )}
                        {credit && <span className="adm-dim"> · {credit}</span>}
                      </td>
                      <td className="adm-dim max-w-[14rem] truncate">
                        {item.talkover ? (
                          <span title={`Starts ${timecode(item.talkoverStartMs ?? 0)} in, music ducked to ${item.duckToPct ?? 0}%`}>
                            {item.talkover.title}
                          </span>
                        ) : (
                          ""
                        )}
                      </td>
                      <td className="num">
                        <Dur ms={item.durationMs} />
                      </td>
                      <td className="num adm-faint text-[0.66rem]">{item.seq.toString()}</td>
                      <td>
                        <div className="flex flex-wrap gap-1">
                          {item.pinned && <Pill tone="pos">pinned</Pill>}
                          {item.droppedAt && <Pill tone="neg" title={item.droppedReason ?? ""}>dropped</Pill>}
                          {item.unscheduledReason && item.track === null && !item.spotUnitSeconds && (
                            <Pill tone="warn" title={item.unscheduledReason}>
                              hole
                            </Pill>
                          )}
                          {seam !== undefined && (
                            <Pill tone="neg" title={`${seam > 0 ? "Gap" : "Overlap"} of ${Math.abs(seam)} ms against the item before.`}>
                              {seam > 0 ? "gap" : "overlap"} {Math.abs(seam)}ms
                            </Pill>
                          )}
                          {item.publishedVersion === null ? (
                            <Pill tone="warn">unpublished</Pill>
                          ) : item.publishedVersion < item.version ? (
                            <Pill tone="warn">behind</Pill>
                          ) : null}
                        </div>
                      </td>
                      {canWrite && (
                        <td>
                          <div className="flex gap-1">
                            <ActionButton
                              action={pinItemAction}
                              fields={{ id: item.id, pinned: item.pinned ? "false" : "true" }}
                              title="A pinned item keeps its air time across every later recompile."
                            >
                              {item.pinned ? "Unpin" : "Pin"}
                            </ActionButton>
                            {!item.droppedAt && (
                              <ActionButton
                                action={dropItemAction}
                                fields={{ id: item.id }}
                                variant="danger"
                                confirm="Drop this item? Filler covers its slot and nothing after it moves."
                              >
                                Drop
                              </ActionButton>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      {holes > 0 && (
        <Section title="Unfilled positions">
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th className="num">#</th>
                  <th>Start</th>
                  <th>Kind</th>
                  <th>Blocked by</th>
                </tr>
              </thead>
              <tbody>
                {items
                  .filter((i) => i.unscheduledReason !== null)
                  .map((i) => (
                    <tr key={i.id}>
                      <td className="num adm-faint">{i.ordinal}</td>
                      <td className="adm-num">{formatStationTime(i.startAt, station.timezone, "second")}</td>
                      <td>
                        <KindPill kind={i.kind} />
                      </td>
                      <td className="adm-neg">{i.unscheduledReason}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </TableWrap>
        </Section>
      )}
    </div>
  );
}
