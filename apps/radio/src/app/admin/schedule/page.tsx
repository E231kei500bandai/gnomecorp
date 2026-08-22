import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { loadStation } from "@/lib/radio/station";
import { stationDowHour } from "@/lib/radio/time";
import { Prisma } from "@/generated/prisma/client";
import type { AssetKind } from "@/generated/prisma/enums";
import type { ClockPositionModel } from "@/generated/prisma/models";
import { rotation } from "@/lib/plain";
import { AdminEmpty, kindFamily, Section } from "@/components/admin/ui";
import { ActionForm, AdmSubmit } from "@/components/admin/forms";
import { saveClockAction } from "../actions";
import { applySoundAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Schedule" };

/**
 * The week: 168 hours of colour, one sentence to change a block of it, and the
 * sounds those colours stand for. The painting matrix this replaces asked the
 * operator to think in cells; a schedule is set the way it is said out loud:
 * "Breakfast on weekday mornings, six until ten."
 */

/** Monday first, because that is how a person says a week. dow 0 is still Sunday. */
const WEEK = [
  { dow: 1, label: "Mon" },
  { dow: 2, label: "Tue" },
  { dow: 3, label: "Wed" },
  { dow: 4, label: "Thu" },
  { dow: 5, label: "Fri" },
  { dow: 6, label: "Sat" },
  { dow: 0, label: "Sun" },
];
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hh = (h: number) => String(h).padStart(2, "0");

/** Stable per clock in creation order, so a new sound never recolours the rest. */
const SWATCH = ["#f5a524", "#7aa2ff", "#3ddc97", "#ff5145", "#c78bff", "#4dd0e1", "#ffd166", "#ef7ac8"];

const HOUR_MS = 3_600_000;

/** Fallback lengths when a rotation or tag has nothing measurable in it yet. */
const ASSUMED_MS: Partial<Record<AssetKind, number>> = {
  MUSIC: 210_000,
  IDENT: 6_000,
  SWEEPER: 8_000,
  LINER: 8_000,
  JINGLE: 10_000,
  STINGER: 4_000,
  DROP: 4_000,
  SONG_INTRO: 12_000,
  GENERAL_CHATTER: 20_000,
  TIME_OF_DAY: 10_000,
  LINK_TO_BREAK: 8_000,
  LINK_TO_NEWS: 8_000,
  NEWS: 90_000,
  MARKET_WRAP: 90_000,
  SKIT: 45_000,
  DJ_SOLO: 45_000,
  PROMO: 30_000,
  SPOT: 30_000,
  EVERGREEN: 180_000,
  FILLER: 30_000,
};

function estimator(
  catAvg: Map<string, number>,
  poolAvg: Map<string, number>,
  kindAvg: Map<string, number>,
  durOfAsset: Map<string, number>,
) {
  return (p: ClockPositionModel): number => {
    if (p.sourceType === "BREAK") return (p.avails ?? 2) * (p.unitSeconds ?? 30) * 1000;
    if (p.sourceType === "ASSET" && p.trackId) return durOfAsset.get(p.trackId) ?? 0;
    const kind = p.kind ?? "MUSIC";
    if (p.sourceType === "CATEGORY" && p.category) {
      const avg = catAvg.get(p.category);
      if (avg) return avg;
    }
    if (p.sourceType === "POOL" && p.poolTag) {
      const avg = poolAvg.get(p.poolTag);
      if (avg) return avg;
    }
    return kindAvg.get(kind) || ASSUMED_MS[kind] || 30_000;
  };
}

/** One spoken line per sound, built from what its steps draw. */
function summarize(positions: ClockPositionModel[], kindOfAsset: Map<string, AssetKind>): string {
  if (positions.length === 0) return "Nothing in it yet";

  const rot = new Map<string, number>();
  let music = 0;
  let talk = 0;
  let imaging = 0;
  let breaks = 0;
  let spots = 0;
  let newsOnHour = false;

  for (const p of positions) {
    if (p.sourceType === "BREAK") {
      breaks += 1;
      continue;
    }
    const kind: AssetKind =
      p.sourceType === "ASSET" && p.trackId ? (kindOfAsset.get(p.trackId) ?? "MUSIC") : (p.kind ?? "MUSIC");
    const family = kindFamily(kind);
    if (family === "music") {
      music += 1;
      const label = rotation(p.category)?.label;
      if (label) rot.set(label, (rot.get(label) ?? 0) + 1);
    } else if (family === "talk") {
      talk += 1;
      if (kind === "NEWS" && p.hardTimeMinute === 0) newsOnHour = true;
    } else if (family === "imaging") {
      imaging += 1;
    } else if (family === "spot") {
      spots += 1;
    }
  }

  const parts: string[] = [];
  if (music > 0) {
    const top = [...rot.entries()].sort((a, b) => b[1] - a[1]).map(([label]) => label);
    if (top.length === 0) parts.push("music");
    else if (top.length === 1) parts.push(`${top[0]} music`);
    else parts.push(`mostly ${top[0]} and ${top[1]} music`);
  }
  if (newsOnHour) parts.push("news on the hour");
  if (talk > (newsOnHour ? 1 : 0)) parts.push("talk between some songs");
  if (imaging > 0) parts.push("idents and sweepers");
  if (breaks > 0) parts.push(`${breaks} ad break${breaks === 1 ? "" : "s"}`);
  else if (spots > 0) parts.push("an ad spot");
  if (parts.length === 0) return "Nothing that plays yet";

  const line = parts.join(" - ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}

export default async function SchedulePage() {
  const user = await requireArea("programming");
  const ctx = await loadStation({});
  const station = ctx.station;
  const canWrite = can(user.role, "programming", "write");

  const airable: Prisma.TrackWhereInput = {
    stationId: station.id,
    state: { in: ["READY", "IN_ROTATION"] },
    OR: [{ airOpusKey: { not: null } }, { airAacKey: { not: null } }],
  };

  const [clocks, slots, byCategory, byPool, byKind] = await Promise.all([
    prisma.clock.findMany({
      where: { stationId: station.id },
      orderBy: { createdAt: "asc" },
      include: { positions: { orderBy: { ordinal: "asc" } } },
    }),
    prisma.gridSlot.findMany({
      where: { stationId: station.id },
      select: { dow: true, hour: true, clockId: true },
    }),
    prisma.track.groupBy({ by: ["category"], where: airable, _avg: { durationMs: true } }),
    prisma.track.groupBy({ by: ["poolTag"], where: airable, _avg: { durationMs: true } }),
    prisma.track.groupBy({ by: ["kind"], where: airable, _avg: { durationMs: true } }),
  ]);

  const pinnedIds = [
    ...new Set(clocks.flatMap((c) => c.positions).flatMap((p) => (p.trackId ? [p.trackId] : []))),
  ];
  const pinned = pinnedIds.length
    ? await prisma.track.findMany({
        where: { id: { in: pinnedIds } },
        select: { id: true, kind: true, durationMs: true },
      })
    : [];

  const estimate = estimator(
    new Map(byCategory.map((r) => [r.category ?? "", r._avg.durationMs ?? 0])),
    new Map(byPool.map((r) => [r.poolTag ?? "", r._avg.durationMs ?? 0])),
    new Map(byKind.map((r) => [r.kind as string, r._avg.durationMs ?? 0])),
    new Map(pinned.map((t) => [t.id, t.durationMs ?? 0])),
  );
  const kindOfAsset = new Map(pinned.map((t) => [t.id, t.kind]));

  const colourOf = new Map(clocks.map((c, i) => [c.id, SWATCH[i % SWATCH.length]]));
  const clockById = new Map(clocks.map((c) => [c.id, c]));
  const sounds = [...clocks].sort((a, b) => a.name.localeCompare(b.name));

  const cell = new Map(slots.map((s) => [`${s.dow}:${s.hour}`, s.clockId]));
  const hoursOf = new Map<string, number>();
  for (const s of slots) hoursOf.set(s.clockId, (hoursOf.get(s.clockId) ?? 0) + 1);
  const offAirHours = slots.filter((s) => clockById.get(s.clockId)?.active === false).length;
  const here = stationDowHour(station.timezone, new Date());

  return (
    <div className="flex flex-col gap-3">
      <Section title="The week">
        <div className="flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            {sounds.map((c) => (
              <span key={c.id} className="flex items-center gap-1.5">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-sm"
                  style={{ background: colourOf.get(c.id) }}
                  aria-hidden
                />
                {c.name}
                {!c.active && <span className="adm-warn">(switched off)</span>}
              </span>
            ))}
            <span className="adm-faint flex items-center gap-1.5">
              <span
                className="inline-block h-2.5 w-2.5 rounded-sm border"
                style={{ borderColor: "var(--adm-border-2)" }}
                aria-hidden
              />
              nothing
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="border-separate" style={{ borderSpacing: 2 }}>
              <thead>
                <tr>
                  <th />
                  {WEEK.map((d) => (
                    <th key={d.dow} className="adm-faint text-[0.65rem] font-normal">
                      {d.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {HOURS.map((hour) => (
                  <tr key={hour}>
                    <th className="adm-faint adm-num pr-1.5 text-right text-[0.6rem] font-normal">{hh(hour)}:00</th>
                    {WEEK.map((d) => {
                      const clock = clockById.get(cell.get(`${d.dow}:${hour}`) ?? "");
                      const now = here.dow === d.dow && here.hour === hour;
                      return (
                        <td key={d.dow}>
                          <div
                            title={`${d.label} ${hh(hour)}:00 - ${clock ? clock.name : "nothing"}${now ? " (now)" : ""}`}
                            className="h-4 w-10 rounded-sm"
                            style={{
                              background: clock ? colourOf.get(clock.id) : "transparent",
                              border: clock ? "1px solid transparent" : "1px solid var(--adm-border)",
                              opacity: clock && !clock.active ? 0.35 : 1,
                              outline: now ? "2px solid var(--adm-text)" : undefined,
                              outlineOffset: now ? 1 : undefined,
                            }}
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="adm-faint text-xs">
            {slots.length} of 168 hours have a sound.
            {slots.length < 168 && " Hours with nothing play filler."}
            {offAirHours > 0 && (
              <span className="adm-warn">
                {" "}
                {offAirHours} of them point at a switched-off sound and play filler too.
              </span>
            )}{" "}
            Times are {station.timezone}.
          </p>

          {canWrite && clocks.length > 0 && (
            <ActionForm
              action={applySoundAction}
              className="flex flex-wrap items-center gap-2 text-sm"
              msgClassName="text-xs"
            >
              <span>Set</span>
              <select name="clockId" defaultValue={sounds[0]?.id} className="adm-select" aria-label="Which sound">
                {sounds.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
                <option value="">nothing</option>
              </select>
              <span>on</span>
              {WEEK.map((d) => (
                <label key={d.dow} className="flex items-center gap-1 text-xs">
                  <input type="checkbox" name="days" value={d.dow} />
                  {d.label}
                </label>
              ))}
              <span>from</span>
              <select name="from" defaultValue="6" className="adm-select" aria-label="From hour">
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {hh(h)}:00
                  </option>
                ))}
              </select>
              <span>to</span>
              <select name="to" defaultValue="10" className="adm-select" aria-label="To hour">
                {HOURS.filter((h) => h > 0).map((h) => (
                  <option key={h} value={h}>
                    {hh(h)}:00
                  </option>
                ))}
                <option value="24">24:00</option>
              </select>
              <AdmSubmit variant="primary" pendingLabel="Setting...">
                Set these hours
              </AdmSubmit>
            </ActionForm>
          )}
        </div>
      </Section>

      <Section
        title="Sounds"
        action={
          canWrite && (
            <ActionForm action={saveClockAction} className="flex items-center gap-2" msgClassName="text-xs">
              <input type="hidden" name="active" value="on" />
              <input
                name="name"
                className="adm-input w-40"
                placeholder="Name a new sound"
                aria-label="Name a new sound"
                required
                autoComplete="off"
              />
              <AdmSubmit pendingLabel="Making...">New sound</AdmSubmit>
            </ActionForm>
          )
        }
      >
        {sounds.length === 0 ? (
          <AdminEmpty>No sounds yet. Name one above and it appears here and on the week.</AdminEmpty>
        ) : (
          <div className="flex flex-col">
            {sounds.map((c) => {
              const est = c.positions.reduce((a, p) => a + estimate(p), 0);
              const mins = Math.round(est / 60_000);
              const wayOff = Math.abs(est - HOUR_MS) > 10 * 60_000;
              const weekHours = hoursOf.get(c.id) ?? 0;
              return (
                <div
                  key={c.id}
                  className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t px-4 py-2 first:border-t-0"
                  style={{ borderColor: "var(--adm-border)" }}
                >
                  <span
                    className="inline-block h-2.5 w-2.5 shrink-0 self-center rounded-sm"
                    style={{ background: colourOf.get(c.id) }}
                    aria-hidden
                  />
                  <Link href={`/admin/schedule/sounds/${c.id}`} className="adm-link text-sm font-medium">
                    {c.name}
                  </Link>
                  {!c.active && <span className="adm-warn text-xs">switched off</span>}
                  <span className="adm-faint min-w-0 flex-1 truncate text-xs" title={summarize(c.positions, kindOfAsset)}>
                    {summarize(c.positions, kindOfAsset)}
                  </span>
                  <span className={`adm-num shrink-0 text-xs ${wayOff ? "adm-warn" : "adm-dim"}`}>
                    about {mins} min
                  </span>
                  <span className={`adm-num shrink-0 text-xs ${weekHours === 0 ? "adm-warn" : "adm-faint"}`}>
                    {weekHours === 0 ? "not on the week" : `${weekHours}h a week`}
                  </span>
                  <Link href={`/admin/schedule/sounds/${c.id}`} className="adm-link shrink-0 text-xs">
                    Edit
                  </Link>
                </div>
              );
            })}
          </div>
        )}
      </Section>
    </div>
  );
}
