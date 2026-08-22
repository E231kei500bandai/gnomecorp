import { StationPlayer } from "@/components/player/station-player";
import { env } from "@/lib/env";
import { loadStation, StationNotFound } from "@/lib/radio/station";

export const dynamic = "force-dynamic";

/**
 * The station.
 *
 * Everything that decides what plays lives in the compiled log, so this page has
 * one job: hand the client the station's name and get out of the way.
 *
 * The player is mounted here rather than in the root layout, which means a
 * client-side navigation to another page stops the audio. Moving <StationPlayer />
 * into layout.tsx fixes that in one line and is the intended end state; the popout
 * is the answer in the meantime.
 */
export default async function Page() {
  let name = "GnomeRadio";
  try {
    name = (await loadStation({ slug: env.stationSlug() })).station.name;
  } catch (err) {
    // A clone with no station row still renders a player, which then reports off
    // air from /api/now. A blank page would be a worse first run.
    if (!(err instanceof StationNotFound)) throw err;
  }

  return (
    // The radio on the wall. No shell, no copy: the unit is the page.
    <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-10">
      <StationPlayer stationName={name} />
    </div>
  );
}
