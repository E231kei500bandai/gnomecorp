import { prisma } from "@/lib/db";
import { requireAnyAdmin } from "@/lib/auth";
import { can, type Area } from "@/lib/rbac";
import { getAllSettings } from "@/lib/settings";
import { loadStation, StationNotFound } from "@/lib/radio/station";
import { StudioNav, type StudioNavItem } from "@/components/admin/sidebar";

export const dynamic = "force-dynamic";
export const metadata = { title: "Studio" };

/**
 * The studio shell. Five places, named for what the operator is doing there, in
 * the operator's words: On Air (what is playing), Music (the songs), Voice (talk
 * and imaging), Schedule (what the week sounds like), Engine (the back of the
 * rack, the one place technical vocabulary is allowed).
 *
 * The layout gates with requireAnyAdmin and each page then gates its own area,
 * which is what lets a producer see the studio at all without seeing the engine.
 */

const NAV: (StudioNavItem & { area: Area })[] = [
  { href: "/admin", label: "On Air", area: "log", match: ["/admin", "/admin/onair"] },
  { href: "/admin/music", label: "Music", area: "library", match: ["/admin/music", "/admin/tracks"] },
  { href: "/admin/voice", label: "Voice", area: "library", match: ["/admin/voice"] },
  { href: "/admin/schedule", label: "Schedule", area: "programming", match: ["/admin/schedule"] },
  { href: "/admin/engine", label: "Engine", area: "ops", match: ["/admin/engine"] },
];

export default async function StudioLayout({ children }: { children: React.ReactNode }) {
  const user = await requireAnyAdmin();

  const [station, needsListen, jobTrouble, settings] = await Promise.all([
    loadStation({})
      .then((ctx) => ctx.station)
      .catch((e) => {
        if (e instanceof StationNotFound) return null;
        throw e;
      }),
    prisma.track.count({ where: { state: { in: ["PENDING_REVIEW", "IN_REVIEW", "CHANGES_REQUESTED"] } } }),
    prisma.audioJob.count({ where: { state: { in: ["FAILED", "QUARANTINED"] } } }),
    getAllSettings(),
  ]);

  const badges: Record<string, number> = {
    "/admin/music": needsListen,
    "/admin/engine": jobTrouble,
  };
  const items: StudioNavItem[] = NAV.filter((n) => can(user.role, n.area, "read")).map((n) => ({
    href: n.href,
    label: n.label,
    match: n.match,
    badge: badges[n.href] || undefined,
  }));

  const off = settings.station_off || station?.status !== "ACTIVE";
  const paused = Object.keys(settings).filter((k) => k !== "station_off" && settings[k as keyof typeof settings]);

  return (
    <div className="adm flex min-h-screen flex-col sm:h-screen sm:min-h-0">
      <div className="adm-topbar flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2.5">
        <span className="flex shrink-0 items-center gap-2 text-sm font-semibold">
          <span className={`gf-lamp ${off ? "" : "gf-lamp-live"}`} aria-hidden />
          {station?.name ?? "GnomeRadio"}
        </span>
        <StudioNav items={items} />
        <span className="ml-auto flex items-center gap-4 text-xs">
          {paused.length > 0 && <span className="adm-warn">{paused.length} paused</span>}
          <span className="adm-faint hidden sm:inline">{user.name ?? user.email}</span>
          {/*
            A plain anchor, not next/link. The root layout decides whether to draw the
            station chrome from the request path, and a layout is not re-rendered on a
            client-side navigation, so a soft link out of /admin lands on the station
            wearing the studio shell.
          */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- see above: a soft
              navigation would not re-run the root layout, so the studio shell would follow
              the operator onto the station page. */}
          <a href="/" className="adm-link">
            Station
          </a>
        </span>
      </div>

      <main id="main" className="min-w-0 flex-1 p-4 sm:min-h-0 sm:overflow-y-auto">
        {station ? (
          children
        ) : (
          <div className="adm-card p-6 text-sm">No station yet. Run the seed, then reload.</div>
        )}
      </main>
    </div>
  );
}
