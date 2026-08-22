import Link from "next/link";
import { clsx } from "clsx";
import { prisma } from "@/lib/db";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { loadStation } from "@/lib/radio/station";
import type { Prisma } from "@/generated/prisma/client";
import { rotation } from "@/lib/plain";
import { AuditionButton } from "@/components/admin/audition";
import { AdminEmpty, Dur, State, TableWrap, ago } from "@/components/admin/ui";
import { LISTEN_STATES, needsListenWhere } from "./attention";

export const dynamic = "force-dynamic";
export const metadata = { title: "Music" };

/**
 * The song library: every track the station can sing, one dense list. Anything
 * waiting for a listen floats to the top and the strip above the list walks the
 * operator straight into the first one.
 */

/** Chip -> query. The category codes mirror the rotation table in plain.ts. */
const CHIPS: { key: string; label: string; where: Prisma.TrackWhereInput }[] = [
  { key: "", label: "All", where: {} },
  { key: "new", label: "New", where: { category: "NEW" } },
  { key: "heavy", label: "Heavy", where: { category: "A" } },
  { key: "medium", label: "Medium", where: { category: "B" } },
  { key: "light", label: "Light", where: { category: "C" } },
  { key: "resting", label: "Resting", where: { state: "RESTING" } },
  { key: "off", label: "Off air", where: { state: { in: ["PULLED", "RIGHTS_HOLD"] } } },
];

function one(sp: Record<string, string | string[] | undefined>, key: string): string {
  const v = sp[key];
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

export default async function MusicPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireArea("library");
  const ctx = await loadStation({});
  const canWrite = can(user.role, "library", "write");
  const sp = await props.searchParams;
  const q = one(sp, "q");
  const chip = CHIPS.find((c) => c.key === one(sp, "filter")) ?? CHIPS[0];
  const now = Date.now();

  const where: Prisma.TrackWhereInput = { stationId: ctx.station.id, kind: "MUSIC", ...chip.where };
  if (q) {
    where.OR = [
      { title: { contains: q, mode: "insensitive" } },
      { onAirCreditName: { contains: q, mode: "insensitive" } },
    ];
  }

  const [rows, waiting, firstWaiting] = await Promise.all([
    prisma.track.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 500,
      select: {
        id: true,
        title: true,
        onAirCreditName: true,
        state: true,
        category: true,
        durationMs: true,
        playCount: true,
        lastAiredAt: true,
        airOpusKey: true,
        airAacKey: true,
        artist: { select: { creditName: true } },
      },
    }),
    prisma.track.count({ where: needsListenWhere(ctx.station.id, "MUSIC") }),
    prisma.track.findFirst({
      where: needsListenWhere(ctx.station.id, "MUSIC"),
      orderBy: { createdAt: "asc" },
      select: { id: true },
    }),
  ]);

  // Waiting-for-a-listen first, then as fetched (newest added first).
  const listen = new Set<string>(LISTEN_STATES);
  const sorted = [...rows].sort((a, b) => Number(listen.has(b.state)) - Number(listen.has(a.state)));

  const href = (key: string) => {
    const params = new URLSearchParams();
    if (key) params.set("filter", key);
    if (q) params.set("q", q);
    const s = params.toString();
    return s ? `/admin/music?${s}` : "/admin/music";
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <form action="/admin/music" className="flex items-center gap-2">
          {chip.key && <input type="hidden" name="filter" value={chip.key} />}
          <input
            name="q"
            defaultValue={q}
            placeholder="Search title or credit"
            className="adm-input w-56"
            autoComplete="off"
          />
          <button className="adm-btn">Search</button>
        </form>
        <div className="flex flex-wrap items-center gap-1">
          {CHIPS.map((c) => (
            <Link
              key={c.key}
              href={href(c.key)}
              className={clsx("adm-btn", c.key === chip.key && "font-semibold")}
              style={c.key === chip.key ? { borderColor: "var(--adm-accent)", color: "var(--adm-accent)" } : undefined}
            >
              {c.label}
            </Link>
          ))}
        </div>
        {canWrite && (
          <Link href="/admin/music/add" className="adm-btn adm-btn-primary ml-auto">
            Add music
          </Link>
        )}
      </div>

      {waiting > 0 && firstWaiting && (
        <Link
          href={`/admin/tracks/${firstWaiting.id}`}
          className="adm-card flex flex-wrap items-center justify-between gap-3 p-3 text-sm"
        >
          <span className="flex items-center gap-2">
            <span className="adm-state-dot" style={{ background: "var(--adm-warn)" }} aria-hidden />
            {waiting === 1 ? "1 track is waiting for a listen" : `${waiting} tracks are waiting for a listen`}
          </span>
          <span className="adm-link text-xs">Start listening</span>
        </Link>
      )}

      <div className="adm-card overflow-hidden">
        {sorted.length === 0 ? (
          <AdminEmpty>{q || chip.key ? "Nothing matches." : "No songs yet."}</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <tbody>
                {sorted.map((t) => {
                  const silent = !t.airOpusKey && !t.airAacKey;
                  return (
                    <tr key={t.id}>
                      <td className="w-9">
                        <AuditionButton trackId={t.id} disabled={silent} />
                      </td>
                      <td className="max-w-[22rem]">
                        <Link href={`/admin/tracks/${t.id}`} className="adm-link truncate">
                          {t.title}
                        </Link>
                      </td>
                      <td className="adm-dim max-w-[12rem] truncate">
                        {t.onAirCreditName || t.artist?.creditName || ""}
                      </td>
                      <td className="whitespace-nowrap">
                        <State state={t.state} />
                      </td>
                      <td className="adm-dim whitespace-nowrap">{rotation(t.category)?.label ?? ""}</td>
                      <td className="num">
                        <Dur ms={t.durationMs} />
                      </td>
                      <td className="adm-faint whitespace-nowrap text-xs">
                        {t.lastAiredAt ? `played ${ago(now - t.lastAiredAt.getTime())}` : "never played"}
                      </td>
                      <td className="num adm-dim whitespace-nowrap">{t.playCount} plays</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </div>

      <span className="adm-faint text-xs">
        {sorted.length} song{sorted.length === 1 ? "" : "s"}
      </span>
    </div>
  );
}
