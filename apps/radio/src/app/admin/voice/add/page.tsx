import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { loadStation } from "@/lib/radio/station";
import type { AssetKind } from "@/generated/prisma/enums";
import { kindLabel } from "@/lib/plain";
import { IngestUploader } from "@/components/admin/uploader";
import { AdminEmpty, Section, State } from "@/components/admin/ui";
import { presignIngestUploadAction, registerAssetAction } from "../../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Add voice" };

/**
 * Add voice: say what the recording is, upload it, watch it come out the other
 * side. The kind picker is the whole difference from adding music, so the
 * descriptions carry the screen and everything else stays out of the way.
 */

const PICKER: { head: string; kinds: { kind: AssetKind; what: string }[] }[] = [
  {
    head: "Station idents and sweepers",
    kinds: [
      { kind: "IDENT", what: "'You're listening to...' 3 to 8 seconds" },
      { kind: "SWEEPER", what: "A produced burst with the station name, played between songs" },
      { kind: "LINER", what: "One spoken line with the station name, nothing under it" },
      { kind: "JINGLE", what: "The station name, sung" },
    ],
  },
  {
    head: "Song intros",
    kinds: [{ kind: "SONG_INTRO", what: "A DJ talking up the opening of one specific song" }],
  },
  {
    head: "Chatter and bits",
    kinds: [
      { kind: "GENERAL_CHATTER", what: "The DJ talking between songs, any subject" },
      { kind: "SKIT", what: "A short comedy bit" },
      { kind: "DJ_SOLO", what: "A longer DJ segment that stands on its own" },
      { kind: "TIME_OF_DAY", what: "Talk tied to morning, afternoon or night, and only played then" },
      { kind: "DROP", what: "A sampled one-liner punched in between songs" },
      { kind: "STINGER", what: "A two-second hit that marks a change" },
      { kind: "BED", what: "Instrumental music for a DJ to talk over" },
    ],
  },
  {
    head: "News and links",
    kinds: [
      { kind: "NEWS", what: "A news read" },
      { kind: "MARKET_WRAP", what: "The market numbers, read out" },
      { kind: "LINK_TO_BREAK", what: "The line that hands over to an ad break" },
      { kind: "LINK_TO_NEWS", what: "The line that hands over to the news" },
    ],
  },
  {
    head: "Promos and ads",
    kinds: [
      { kind: "PROMO", what: "The station plugging its own programming" },
      { kind: "SPOT", what: "A sponsor's ad, usually 30 seconds" },
    ],
  },
  {
    head: "Fallback",
    kinds: [
      { kind: "EVERGREEN", what: "Safe filler that works on any day at any hour" },
      { kind: "FILLER", what: "Short pieces the schedule uses to plug gaps" },
    ],
  },
];

const DAY = 86_400_000;

export default async function AddVoicePage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireArea("library");
  const ctx = await loadStation({});
  const canWrite = can(user.role, "library", "write");
  const sp = await props.searchParams;
  const raw = Array.isArray(sp.kind) ? sp.kind[0] : sp.kind;
  const choice = PICKER.flatMap((g) => g.kinds).find((k) => k.kind === raw) ?? null;

  const recent = await prisma.track.findMany({
    where: { stationId: ctx.station.id, kind: { not: "MUSIC" }, createdAt: { gte: new Date(Date.now() - DAY) } },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: {
      id: true,
      title: true,
      kind: true,
      state: true,
      audioJobs: { orderBy: { createdAt: "desc" }, take: 1, select: { state: true, error: true } },
    },
  });

  const refreshHref = choice ? `/admin/voice/add?kind=${choice.kind}` : "/admin/voice/add";

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-3">
      {canWrite && !choice && (
        <Section title="What is this recording?">
          <div className="flex flex-col gap-4 px-4 py-3">
            {PICKER.map((g) => (
              <div key={g.head}>
                <div className="adm-kpi-label mb-0.5">{g.head}</div>
                <div className="flex flex-col">
                  {g.kinds.map((k) => (
                    <Link
                      key={k.kind}
                      href={`/admin/voice/add?kind=${k.kind}`}
                      className="adm-readout -mx-2 rounded px-2 hover:bg-[var(--adm-surface-2)]"
                    >
                      <span className="w-28 shrink-0 text-sm font-medium">{kindLabel(k.kind)}</span>
                      <span className="adm-dim min-w-0 flex-1 text-xs">{k.what}</span>
                    </Link>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Section>
      )}

      {canWrite && choice && (
        <Section title="Add voice">
          <div className="flex flex-col gap-3 px-4 py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="min-w-0 text-sm">
                <span className="font-medium">{kindLabel(choice.kind)}</span>{" "}
                <span className="adm-dim">{choice.what}</span>
              </span>
              <Link href="/admin/voice/add" className="adm-link shrink-0 text-xs">
                Change
              </Link>
            </div>
            <IngestUploader
              presign={presignIngestUploadAction}
              register={registerAssetAction}
              kinds={[choice.kind]}
              categories={[]}
            />
          </div>
        </Section>
      )}

      <Section
        title="Just uploaded"
        action={
          // eslint-disable-next-line @next/next/no-html-link-for-pages -- a full reload is the
          // refresh; a soft navigation to the same URL would serve the client cache.
          <a href={refreshHref} className="adm-btn">
            Refresh
          </a>
        }
      >
        {recent.length === 0 ? (
          <AdminEmpty>Nothing uploaded in the last day.</AdminEmpty>
        ) : (
          <div className="px-4 py-1">
            {recent.map((t) => {
              const job = t.audioJobs[0];
              const failed = job && (job.state === "FAILED" || job.state === "QUARANTINED");
              const ready = t.state === "PENDING_REVIEW" || t.state === "IN_REVIEW";
              return (
                <div key={t.id} className="adm-readout">
                  <span className="flex min-w-0 items-baseline gap-2">
                    <Link href={`/admin/tracks/${t.id}`} className="adm-link truncate">
                      {t.title}
                    </Link>
                    <span className="adm-faint shrink-0 text-xs">{kindLabel(t.kind)}</span>
                  </span>
                  {failed ? (
                    <span className="adm-neg max-w-[18rem] shrink-0 truncate text-xs" title={job.error ?? ""}>
                      Failed: {job.error ?? "processing failed"}
                    </span>
                  ) : (
                    <span className="flex shrink-0 items-center gap-3">
                      <State state={t.state} />
                      {ready && (
                        <Link href={`/admin/tracks/${t.id}`} className="adm-link text-xs">
                          Open
                        </Link>
                      )}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Section>
    </div>
  );
}
