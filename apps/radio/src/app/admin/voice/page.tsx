import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { loadStation } from "@/lib/radio/station";
import type { AssetKind } from "@/generated/prisma/enums";
import { kindLabel } from "@/lib/plain";
import { AuditionButton } from "@/components/admin/audition";
import { AdminEmpty, Dur, Section, State, TableWrap, ago } from "@/components/admin/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Voice" };

/**
 * The talk and imaging shelf: everything the station says between songs, grouped
 * by what a recording is for. Talk goes stale the way music does not, so the one
 * health signal on each group is the age of its newest recording.
 */

const GROUPS: { head: string; kinds: AssetKind[] }[] = [
  { head: "Station idents and sweepers", kinds: ["IDENT", "SWEEPER", "LINER", "JINGLE"] },
  { head: "Song intros", kinds: ["SONG_INTRO"] },
  {
    head: "Chatter and bits",
    kinds: ["GENERAL_CHATTER", "SKIT", "DJ_SOLO", "TIME_OF_DAY", "DROP", "STINGER", "BED"],
  },
  { head: "News and links", kinds: ["NEWS", "MARKET_WRAP", "LINK_TO_BREAK", "LINK_TO_NEWS"] },
  { head: "Promos and ads", kinds: ["PROMO", "SPOT"] },
  { head: "Fallback", kinds: ["EVERGREEN", "FILLER"] },
];

const ATTENTION = new Set(["PENDING_REVIEW", "IN_REVIEW", "CHANGES_REQUESTED"]);
const DAY = 86_400_000;

type Row = {
  id: string;
  kind: AssetKind;
  title: string;
  onAirCreditName: string;
  state: string;
  durationMs: number | null;
  playCount: number;
  lastAiredAt: Date | null;
  createdAt: Date;
  airOpusKey: string | null;
  airAacKey: string | null;
  artist: { creditName: string } | null;
};

function freshness(tracks: Row[], now: number, staleDays: number) {
  if (tracks.length === 0) return null;
  const newest = Math.max(...tracks.map((t) => t.createdAt.getTime()));
  const days = Math.floor((now - newest) / DAY);
  const text = days <= 0 ? "Newest is from today" : days === 1 ? "Newest is 1 day old" : `Newest is ${days} days old`;
  return <span className={`text-xs ${days > staleDays ? "adm-warn" : "adm-faint"}`}>{text}</span>;
}

function GroupRows({ tracks, now }: { tracks: Row[]; now: number }) {
  return (
    <TableWrap>
      <table className="adm-table">
        <tbody>
          {tracks.map((t) => {
            const silent = !t.airOpusKey && !t.airAacKey;
            return (
              <tr key={t.id}>
                <td className="w-9">
                  <AuditionButton trackId={t.id} disabled={silent} />
                </td>
                <td className="max-w-[20rem]">
                  <Link href={`/admin/tracks/${t.id}`} className="adm-link truncate">
                    {t.title}
                  </Link>
                </td>
                <td className="adm-dim whitespace-nowrap">{kindLabel(t.kind)}</td>
                <td className="adm-dim max-w-[10rem] truncate">{t.onAirCreditName || t.artist?.creditName || ""}</td>
                <td className="whitespace-nowrap">
                  <State state={t.state} />
                </td>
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
  );
}

export default async function VoicePage() {
  const user = await requireArea("library");
  const ctx = await loadStation({});
  const canWrite = can(user.role, "library", "write");
  const now = Date.now();

  const rows: Row[] = await prisma.track.findMany({
    where: { stationId: ctx.station.id, kind: { not: "MUSIC" } },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      kind: true,
      title: true,
      onAirCreditName: true,
      state: true,
      durationMs: true,
      playCount: true,
      lastAiredAt: true,
      createdAt: true,
      airOpusKey: true,
      airAacKey: true,
      artist: { select: { creditName: true } },
    },
  });

  const grouped = new Set<string>(GROUPS.flatMap((g) => g.kinds));
  const leftover = rows.filter((t) => !grouped.has(t.kind));
  const sortGroup = (tracks: Row[]) =>
    [...tracks].sort((a, b) => Number(ATTENTION.has(b.state)) - Number(ATTENTION.has(a.state)));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="adm-dim text-xs">{rows.length} recordings</span>
        {canWrite && (
          <Link href="/admin/voice/add" className="adm-btn adm-btn-primary">
            Add voice
          </Link>
        )}
      </div>

      {GROUPS.map((g) => {
        const tracks = sortGroup(rows.filter((t) => g.kinds.includes(t.kind)));
        return (
          <Section key={g.head} title={g.head} action={freshness(tracks, now, ctx.station.talkStalenessDays)}>
            {tracks.length === 0 ? <AdminEmpty>Nothing here yet.</AdminEmpty> : <GroupRows tracks={tracks} now={now} />}
          </Section>
        );
      })}

      {leftover.length > 0 && (
        <Section title="Everything else">
          <GroupRows tracks={sortGroup(leftover)} now={now} />
        </Section>
      )}
    </div>
  );
}
