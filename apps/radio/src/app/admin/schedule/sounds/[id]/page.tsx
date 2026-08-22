import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { loadStation } from "@/lib/radio/station";
import { Prisma } from "@/generated/prisma/client";
import { RuleKind } from "@/generated/prisma/enums";
import type { AssetKind } from "@/generated/prisma/enums";
import type { ClockPositionModel } from "@/generated/prisma/models";
import { kindLabel, rotation } from "@/lib/plain";
import { AdminEmpty, Section, timecode } from "@/components/admin/ui";
import { ActionButton, ActionForm, AdmSubmit, Check, Field } from "@/components/admin/forms";
import {
  deleteCategoryAction,
  deleteClockAction,
  deletePositionAction,
  deleteRuleAction,
  movePositionAction,
  saveCategoryAction,
  saveClockAction,
  saveRuleAction,
} from "../../../actions";
import { addStepAction, saveStepAction } from "../../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sound" };

/**
 * One sound, edited the way it is described: an ordered list of "Play ..."
 * sentences. Each sentence's select encodes the whole draw (rotation, kind, tag,
 * exact track or break) in one value that ../../actions.ts decodes, so the form
 * never shows an operator a source type. The rotation sizes and spacing rules sit
 * on this page too, because "the hour sounds wrong" is one conversation.
 */

const HOUR_MS = 3_600_000;
const hh = (n: number) => String(n).padStart(2, "0");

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

/** What each non-music kind is called after the word "Play". */
const STEP_KIND: [AssetKind, string][] = [
  ["IDENT", "a station ident"],
  ["SWEEPER", "a sweeper"],
  ["LINER", "a liner"],
  ["JINGLE", "a jingle"],
  ["BED", "a music bed"],
  ["STINGER", "a stinger"],
  ["DROP", "a drop"],
  ["SONG_INTRO", "a song intro"],
  ["GENERAL_CHATTER", "some chatter"],
  ["SKIT", "a skit"],
  ["DJ_SOLO", "a DJ bit"],
  ["TIME_OF_DAY", "a time check"],
  ["NEWS", "a news bulletin"],
  ["MARKET_WRAP", "a market wrap"],
  ["LINK_TO_BREAK", "a link into the break"],
  ["LINK_TO_NEWS", "a link into the news"],
  ["PROMO", "a promo"],
  ["SPOT", "an ad spot"],
  ["EVERGREEN", "an evergreen track"],
  ["FILLER", "filler"],
];

function stepKindLabel(kind: string): string {
  return STEP_KIND.find(([k]) => k === kind)?.[1] ?? `any ${kind.toLowerCase().replace(/_/g, " ")}`;
}

/** The select value for a position. Mirrors decodeWhat in ../../actions.ts. */
function whatOf(p: ClockPositionModel): string {
  switch (p.sourceType) {
    case "CATEGORY":
      return (p.kind ?? "MUSIC") === "MUSIC" ? `cat:${p.category ?? ""}` : `catk:${p.kind}:${p.category ?? ""}`;
    case "POOL":
      return `pool:${p.kind ?? ""}:${p.poolTag ?? ""}`;
    case "ASSET":
      return `asset:${p.trackId ?? ""}`;
    case "BREAK":
      return "break";
  }
}

/** A truthful sentence for a saved shape the standard menu does not offer. */
function describeOdd(p: ClockPositionModel): string {
  switch (p.sourceType) {
    case "CATEGORY": {
      const where = p.category ? (rotation(p.category)?.label ?? p.category) : "anywhere";
      return (p.kind ?? "MUSIC") === "MUSIC" ? `a song from ${where}` : `${stepKindLabel(p.kind ?? "")} from ${where}`;
    }
    case "POOL": {
      const what = p.kind ? stepKindLabel(p.kind) : "anything";
      return p.poolTag ? `${what} tagged ${p.poolTag}` : what;
    }
    case "ASSET":
      return "a track that is no longer airable";
    case "BREAK":
      return "an ad break";
  }
}

interface Opt {
  value: string;
  label: string;
}
interface OptGroup {
  name: string;
  opts: Opt[];
}

function buildOptions(
  categories: { code: string }[],
  poolTags: string[],
  assets: { id: string; title: string; kind: AssetKind }[],
  positions: ClockPositionModel[],
): OptGroup[] {
  const groups: OptGroup[] = [
    {
      name: "Songs",
      opts: categories.map((c) => ({
        value: `cat:${c.code}`,
        label: `a song from ${rotation(c.code)?.label ?? c.code}`,
      })),
    },
    { name: "Talk and imaging", opts: STEP_KIND.map(([k, label]) => ({ value: `pool:${k}:`, label })) },
    ...(poolTags.length
      ? [{ name: "By tag", opts: poolTags.map((t) => ({ value: `pool::${t}`, label: `anything tagged ${t}` })) }]
      : []),
    { name: "Breaks", opts: [{ value: "break", label: "an ad break" }] },
    ...(assets.length
      ? [
          {
            name: "One exact track",
            opts: assets.map((a) => ({
              value: `asset:${a.id}`,
              label: a.kind === "MUSIC" ? a.title : `${a.title} (${kindLabel(a.kind).toLowerCase()})`,
            })),
          },
        ]
      : []),
  ];

  // Existing steps whose exact shape is off the menu (a kind scoped to a tag, a
  // pulled track) still have to render truthfully, so they get their own entries.
  const known = new Set(groups.flatMap((g) => g.opts.map((o) => o.value)));
  const extras: Opt[] = [];
  for (const p of positions) {
    const value = whatOf(p);
    if (known.has(value)) continue;
    known.add(value);
    extras.push({ value, label: describeOdd(p) });
  }
  if (extras.length) groups.push({ name: "As saved", opts: extras });
  return groups;
}

function labelFor(groups: OptGroup[], value: string): string {
  for (const g of groups) for (const o of g.opts) if (o.value === value) return o.label;
  return value;
}

const RULE_SENTENCE: Record<RuleKind, { before: string; after?: string; noValue?: boolean }> = {
  ARTIST_SEPARATION: { before: "Do not play the same artist within", after: "minutes" },
  TITLE_SEPARATION: { before: "Do not play the same song within", after: "minutes" },
  CATEGORY_REST: { before: "Leave", after: "minutes between songs from the same rotation" },
  ENERGY_STEP: { before: "Never jump more than", after: "energy steps between songs" },
  MOOD_SEPARATION: { before: "Leave", after: "minutes between songs with the same mood" },
  ERA_SEPARATION: { before: "Leave", after: "minutes between songs from the same era" },
  DAYPART_RESTRICT: { before: "Keep tracks to their allowed hours", noValue: true },
  TALK_SEPARATION: { before: "Do not repeat the same talk within", after: "minutes" },
};

function addRuleLabel(kind: RuleKind): string {
  const t = RULE_SENTENCE[kind];
  return t.noValue ? t.before : `${t.before} N ${t.after ?? ""}`.trim();
}

export default async function SoundPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireArea("programming");
  const { id } = await params;
  const ctx = await loadStation({});
  const station = ctx.station;
  const canWrite = can(user.role, "programming", "write");

  const clock = await prisma.clock.findFirst({
    where: { id, stationId: station.id },
    include: { positions: { orderBy: { ordinal: "asc" } } },
  });
  if (!clock) notFound();

  const airable: Prisma.TrackWhereInput = {
    stationId: station.id,
    state: { in: ["READY", "IN_ROTATION"] },
    OR: [{ airOpusKey: { not: null } }, { airAacKey: { not: null } }],
  };

  const [byCategory, byPool, byKind, assets, slotsAll, catPositions, rules] = await Promise.all([
    prisma.track.groupBy({ by: ["category"], where: airable, _avg: { durationMs: true }, _count: true }),
    prisma.track.groupBy({ by: ["poolTag"], where: airable, _avg: { durationMs: true } }),
    prisma.track.groupBy({ by: ["kind"], where: airable, _avg: { durationMs: true } }),
    prisma.track.findMany({
      where: airable,
      orderBy: { title: "asc" },
      take: 300,
      select: { id: true, title: true, kind: true, durationMs: true },
    }),
    prisma.gridSlot.findMany({ where: { stationId: station.id }, select: { clockId: true } }),
    prisma.clockPosition.findMany({
      where: { clock: { stationId: station.id }, sourceType: "CATEGORY" },
      select: { clockId: true, category: true },
    }),
    prisma.rule.findMany({
      where: { stationId: station.id },
      orderBy: [{ sortOrder: "asc" }, { kind: "asc" }],
    }),
  ]);

  // A pinned track that has left the airable set still needs its kind and length.
  const onMenu = new Set(assets.map((a) => a.id));
  const missingIds = [
    ...new Set(clock.positions.flatMap((p) => (p.trackId && !onMenu.has(p.trackId) ? [p.trackId] : []))),
  ];
  const offMenu = missingIds.length
    ? await prisma.track.findMany({
        where: { id: { in: missingIds } },
        select: { id: true, kind: true, durationMs: true },
      })
    : [];

  const kindOfAsset = new Map<string, AssetKind>([...assets, ...offMenu].map((t) => [t.id, t.kind]));
  const estimate = estimator(
    new Map(byCategory.map((r) => [r.category ?? "", r._avg.durationMs ?? 0])),
    new Map(byPool.map((r) => [r.poolTag ?? "", r._avg.durationMs ?? 0])),
    new Map(byKind.map((r) => [r.kind as string, r._avg.durationMs ?? 0])),
    new Map([...assets, ...offMenu].map((t) => [t.id, t.durationMs ?? 0])),
  );

  const poolTags = byPool.flatMap((r) => (r.poolTag ? [r.poolTag] : [])).sort();
  const groups = buildOptions(ctx.categories, poolTags, assets, clock.positions);

  const isMusicStep = (p: ClockPositionModel): boolean =>
    p.sourceType === "CATEGORY"
      ? (p.kind ?? "MUSIC") === "MUSIC"
      : p.sourceType === "ASSET" && !!p.trackId && kindOfAsset.get(p.trackId) === "MUSIC";

  const projected = clock.positions.reduce((a, p) => a + estimate(p), 0);
  const mins = Math.round(projected / 60_000);
  const wayOff = Math.abs(projected - HOUR_MS) > 10 * 60_000;
  const weekHours = slotsAll.filter((s) => s.clockId === clock.id).length;

  // How fast each rotation turns over: its size against how many of the week's
  // hours draw a song from it, assuming a sound plays through about once an hour.
  const sizeByCode = new Map(byCategory.map((r) => [r.category ?? "", r._count]));
  const perClock = new Map<string, Map<string, number>>();
  for (const p of catPositions) {
    if (!p.category) continue;
    const m = perClock.get(p.clockId) ?? new Map<string, number>();
    m.set(p.category, (m.get(p.category) ?? 0) + 1);
    perClock.set(p.clockId, m);
  }
  const drawsPerWeek = new Map<string, number>();
  for (const slot of slotsAll) {
    const m = perClock.get(slot.clockId);
    if (!m) continue;
    for (const [code, n] of m) drawsPerWeek.set(code, (drawsPerWeek.get(code) ?? 0) + n);
  }
  const rotationRows = ctx.categories.map((c) => {
    const size = sizeByCode.get(c.code) ?? 0;
    const draws = drawsPerWeek.get(c.code) ?? 0;
    const turnover = draws > 0 && size > 0 ? (size * 168) / draws : null;
    return { category: c, size, draws, turnover };
  });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href="/admin/schedule" className="adm-link text-xs">
          Back to the week
        </Link>
        <span className={`text-xs ${weekHours === 0 ? "adm-warn" : "adm-faint"}`}>
          {weekHours === 0 ? "Not on the week yet" : `On the week for ${weekHours} of 168 hours`}
        </span>
      </div>

      {canWrite ? (
        <div className="adm-card flex flex-wrap items-end justify-between gap-3 p-4">
          <ActionForm action={saveClockAction} className="flex flex-wrap items-end gap-3" msgClassName="text-xs">
            <input type="hidden" name="id" value={clock.id} />
            <Field label="Name">
              <input name="name" defaultValue={clock.name} className="adm-input w-56" required autoComplete="off" />
            </Field>
            <Field label="Notes">
              <input name="notes" defaultValue={clock.notes ?? ""} className="adm-input w-64" autoComplete="off" />
            </Field>
            <Check
              name="active"
              label="In use"
              defaultChecked={clock.active}
              hint="Off means hours set to this sound play filler instead."
            />
            <AdmSubmit pendingLabel="Saving...">Save</AdmSubmit>
          </ActionForm>
          <ActionButton
            action={deleteClockAction}
            fields={{ id: clock.id }}
            variant="danger"
            confirm={`Delete ${clock.name}?`}
          >
            Delete
          </ActionButton>
        </div>
      ) : (
        <div className="adm-card flex flex-wrap items-baseline gap-3 p-4">
          <span className="text-base font-semibold">{clock.name}</span>
          {!clock.active && <span className="adm-warn text-xs">switched off</span>}
          {clock.notes && <span className="adm-faint text-xs">{clock.notes}</span>}
        </div>
      )}

      <Section title="What plays, in order">
        {clock.positions.length === 0 ? (
          <AdminEmpty>No steps yet. Hours set to this sound play filler until it has some.</AdminEmpty>
        ) : (
          <div className="flex flex-col">
            {clock.positions.map((p, i) => (
              <div
                key={p.id}
                className="flex flex-wrap items-center gap-2 border-t px-3 py-1.5 first:border-t-0"
                style={{ borderColor: "var(--adm-border)" }}
              >
                <span className="adm-num adm-faint w-5 shrink-0 text-right text-xs">{i + 1}</span>
                {canWrite ? (
                  <>
                    <ActionButton action={movePositionAction} fields={{ id: p.id, dir: "up" }} title="Move up">
                      Up
                    </ActionButton>
                    <ActionButton action={movePositionAction} fields={{ id: p.id, dir: "down" }} title="Move down">
                      Down
                    </ActionButton>
                    <ActionForm
                      action={saveStepAction}
                      className="flex flex-wrap items-center gap-2 text-sm"
                      msgClassName="text-xs"
                    >
                      <input type="hidden" name="id" value={p.id} />
                      <span>Play</span>
                      <select name="what" defaultValue={whatOf(p)} className="adm-select max-w-72" aria-label="What this step plays">
                        {groups.map((g) => (
                          <optgroup key={g.name} label={g.name}>
                            {g.opts.map((o) => (
                              <option key={o.value} value={o.value}>
                                {o.label}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                      {p.sourceType === "BREAK" && (
                        <>
                          <span>of</span>
                          <input
                            name="avails"
                            type="number"
                            min={1}
                            max={12}
                            defaultValue={p.avails ?? 2}
                            className="adm-input w-14"
                            aria-label="How many spots"
                          />
                          <span>x</span>
                          <input
                            name="unitSeconds"
                            type="number"
                            min={5}
                            max={180}
                            defaultValue={p.unitSeconds ?? 30}
                            className="adm-input w-16"
                            aria-label="Seconds each"
                          />
                          <span>seconds</span>
                        </>
                      )}
                      {isMusicStep(p) && (
                        <Check name="allowTalkover" label="DJ may talk over the intro" defaultChecked={p.allowTalkover} />
                      )}
                      {p.hardTimeMinute !== null && (
                        <span className="adm-num adm-faint text-xs">pinned to :{hh(p.hardTimeMinute)}</span>
                      )}
                      <details>
                        <summary className="adm-link cursor-pointer text-xs">More</summary>
                        <span className="inline-flex items-center gap-2 pt-1 text-xs">
                          Pin to
                          <input
                            name="hardTimeMinute"
                            type="number"
                            min={0}
                            max={59}
                            defaultValue={p.hardTimeMinute ?? ""}
                            className="adm-input w-14"
                            aria-label="Minute past the hour"
                          />
                          minutes past the hour
                        </span>
                      </details>
                      <AdmSubmit pendingLabel="Saving...">Save</AdmSubmit>
                    </ActionForm>
                    <span className="adm-num adm-faint ml-auto shrink-0 text-xs">{timecode(estimate(p))}</span>
                    <ActionButton action={deletePositionAction} fields={{ id: p.id }} title="Remove this step">
                      Remove
                    </ActionButton>
                  </>
                ) : (
                  <>
                    <span className="text-sm">
                      Play {labelFor(groups, whatOf(p))}
                      {p.sourceType === "BREAK" ? ` of ${p.avails ?? 2} x ${p.unitSeconds ?? 30} seconds` : ""}
                      {p.allowTalkover ? " - DJ may talk over the intro" : ""}
                      {p.hardTimeMinute !== null ? ` - pinned to :${hh(p.hardTimeMinute)}` : ""}
                    </span>
                    <span className="adm-num adm-faint ml-auto text-xs">{timecode(estimate(p))}</span>
                  </>
                )}
              </div>
            ))}
          </div>
        )}

        {clock.positions.length > 0 && (
          <p
            className={`border-t px-4 py-2 text-sm ${wayOff ? "adm-warn" : "adm-dim"}`}
            style={{ borderColor: "var(--adm-border)" }}
          >
            This adds up to about {mins} minutes.
          </p>
        )}

        {canWrite && (
          <div className="border-t px-3 py-2" style={{ borderColor: "var(--adm-border)" }}>
            <ActionForm action={addStepAction} className="flex flex-wrap items-center gap-2 text-sm" msgClassName="text-xs">
              <input type="hidden" name="clockId" value={clock.id} />
              <span>Add a step: play</span>
              <select
                name="what"
                defaultValue={`cat:${ctx.categories[0]?.code ?? ""}`}
                className="adm-select max-w-72"
                aria-label="What the new step plays"
              >
                {groups.map((g) => (
                  <optgroup key={g.name} label={g.name}>
                    {g.opts.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <AdmSubmit variant="primary" pendingLabel="Adding...">
                Add
              </AdmSubmit>
            </ActionForm>
          </div>
        )}
      </Section>

      <Section title="Rotations">
        {rotationRows.length === 0 ? (
          <AdminEmpty>No rotations yet. Songs have nowhere to live until there is at least one.</AdminEmpty>
        ) : (
          <div className="flex flex-col">
            {rotationRows.map(({ category: c, size, draws, turnover }) => (
              <div
                key={c.id}
                className="border-t px-4 py-2 first:border-t-0"
                style={{ borderColor: "var(--adm-border)" }}
              >
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="text-sm font-medium">{rotation(c.code)?.label ?? c.code}</span>
                  <span className="adm-faint text-xs">{rotation(c.code)?.blurb}</span>
                  <span className="adm-num ml-auto text-xs">
                    {size} song{size === 1 ? "" : "s"}
                  </span>
                  <span className={`text-xs ${size === 0 || draws === 0 ? "adm-warn" : "adm-dim"}`}>
                    {size === 0
                      ? "empty"
                      : draws === 0
                        ? "no sound draws from it"
                        : `a song comes back roughly every ${turnover! >= 10 ? Math.round(turnover!) : turnover!.toFixed(1)} hours`}
                  </span>
                </div>
                {canWrite && (
                  <details className="mt-1">
                    <summary className="adm-link cursor-pointer text-xs">More</summary>
                    <div className="mt-2 flex flex-wrap items-end gap-2">
                      <ActionForm
                        action={saveCategoryAction}
                        className="flex flex-wrap items-end gap-2"
                        msgClassName="text-xs"
                      >
                        <input type="hidden" name="id" value={c.id} />
                        <Field label="Code">
                          <input name="code" defaultValue={c.code} className="adm-input w-20" required />
                        </Field>
                        <Field label="Name">
                          <input name="name" defaultValue={c.name} className="adm-input w-36" />
                        </Field>
                        <Field label="Cycle aim, hours" hint="How long a full pass through this rotation should take.">
                          <input
                            name="targetTurnoverHours"
                            type="number"
                            min={1}
                            defaultValue={c.targetTurnoverHours ?? ""}
                            className="adm-input w-20"
                          />
                        </Field>
                        <Field label="Rest last picks" hint="The most recent picks sit out until this many others have played.">
                          <input name="historyDepth" type="number" min={0} defaultValue={c.historyDepth} className="adm-input w-20" />
                        </Field>
                        <Field label="Only from hour" hint="Leave both blank to play all day.">
                          <input
                            name="daypartStart"
                            type="number"
                            min={0}
                            max={23}
                            defaultValue={c.daypartStart ?? ""}
                            className="adm-input w-16"
                          />
                        </Field>
                        <Field label="to hour">
                          <input
                            name="daypartEnd"
                            type="number"
                            min={0}
                            max={23}
                            defaultValue={c.daypartEnd ?? ""}
                            className="adm-input w-16"
                          />
                        </Field>
                        <Field label="Order">
                          <input name="sortOrder" type="number" defaultValue={c.sortOrder} className="adm-input w-16" />
                        </Field>
                        <AdmSubmit pendingLabel="Saving...">Save</AdmSubmit>
                      </ActionForm>
                      <ActionButton
                        action={deleteCategoryAction}
                        fields={{ id: c.id }}
                        variant="danger"
                        confirm={`Delete ${c.code}?`}
                      >
                        Delete
                      </ActionButton>
                    </div>
                  </details>
                )}
              </div>
            ))}
            {canWrite && (
              <details className="border-t px-4 py-2" style={{ borderColor: "var(--adm-border)" }}>
                <summary className="adm-link cursor-pointer text-xs">Add a rotation</summary>
                <ActionForm action={saveCategoryAction} className="mt-2 flex flex-wrap items-end gap-2" msgClassName="text-xs">
                  <Field label="Code">
                    <input name="code" placeholder="D" className="adm-input w-20" required />
                  </Field>
                  <Field label="Name">
                    <input name="name" placeholder="Specials" className="adm-input w-36" />
                  </Field>
                  <input type="hidden" name="historyDepth" value="8" />
                  <AdmSubmit pendingLabel="Adding...">Add</AdmSubmit>
                </ActionForm>
              </details>
            )}
          </div>
        )}
      </Section>

      <details className="adm-card">
        <summary className="adm-panel-head adm-link cursor-pointer text-sm">Spacing rules</summary>
        <div className="flex flex-col">
          {rules.length === 0 && (
            <p className="adm-faint px-4 py-3 text-sm">
              No rules written down. The station still keeps the same song {station.titleSepMinutes} minutes apart
              and the same artist {station.artistSepMinutes}.
            </p>
          )}
          {rules.map((r) => {
            const t = RULE_SENTENCE[r.kind];
            return (
              <div
                key={r.id}
                className="flex flex-wrap items-center gap-2 border-t px-4 py-2 text-sm first:border-t-0"
                style={{ borderColor: "var(--adm-border)" }}
              >
                {canWrite ? (
                  <>
                    <ActionForm action={saveRuleAction} className="flex flex-wrap items-center gap-2" msgClassName="text-xs">
                      <input type="hidden" name="id" value={r.id} />
                      <input type="hidden" name="kind" value={r.kind} />
                      <input type="hidden" name="sortOrder" value={r.sortOrder} />
                      <span>{t.before}</span>
                      {t.noValue ? (
                        <input type="hidden" name="value" value={r.value} />
                      ) : (
                        <input
                          name="value"
                          type="number"
                          min={0}
                          defaultValue={r.value}
                          className="adm-input w-20"
                          aria-label="How many"
                        />
                      )}
                      {t.after && <span>{t.after}</span>}
                      <select
                        name="scopeCategory"
                        defaultValue={r.scopeCategory ?? ""}
                        className="adm-select"
                        aria-label="Which rotation this rule covers"
                      >
                        <option value="">in every rotation</option>
                        {ctx.categories.map((c) => (
                          <option key={c.id} value={c.code}>
                            in {rotation(c.code)?.label ?? c.code} only
                          </option>
                        ))}
                      </select>
                      <Check
                        name="breakable"
                        label="Can bend if stuck"
                        defaultChecked={r.breakable}
                        hint="Off means the schedule leaves a gap rather than break this rule."
                      />
                      <Check name="enabled" label="On" defaultChecked={r.enabled} />
                      <AdmSubmit pendingLabel="Saving...">Save</AdmSubmit>
                    </ActionForm>
                    <ActionButton action={deleteRuleAction} fields={{ id: r.id }} variant="danger" className="ml-auto">
                      Delete
                    </ActionButton>
                  </>
                ) : (
                  <span className={r.enabled ? "" : "adm-faint"}>
                    {t.before}
                    {t.noValue ? "" : ` ${r.value}`}
                    {t.after ? ` ${t.after}` : ""}
                    {r.scopeCategory ? ` in ${rotation(r.scopeCategory)?.label ?? r.scopeCategory} only` : ""}
                    {r.enabled ? "" : " (off)"}
                  </span>
                )}
              </div>
            );
          })}
          {canWrite && (
            <div className="border-t px-4 py-3" style={{ borderColor: "var(--adm-border)" }}>
              <ActionForm action={saveRuleAction} className="flex flex-wrap items-end gap-2" msgClassName="text-xs">
                <Field label="New rule">
                  <select name="kind" defaultValue="ARTIST_SEPARATION" className="adm-select">
                    {Object.values(RuleKind).map((k) => (
                      <option key={k} value={k}>
                        {addRuleLabel(k)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="N">
                  <input name="value" type="number" min={0} defaultValue={45} className="adm-input w-20" />
                </Field>
                <Check name="breakable" label="Can bend if stuck" defaultChecked />
                <Check name="enabled" label="On" defaultChecked />
                <AdmSubmit pendingLabel="Adding...">Add rule</AdmSubmit>
              </ActionForm>
            </div>
          )}
        </div>
      </details>
    </div>
  );
}
