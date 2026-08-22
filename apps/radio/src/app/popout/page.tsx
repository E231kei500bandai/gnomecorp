import type { Metadata } from "next";

import { StationPlayer } from "@/components/player/station-player";
import { env } from "@/lib/env";
import { loadStation, StationNotFound } from "@/lib/radio/station";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "GnomeRadio",
  robots: { index: false },
};

/**
 * The bare-window player, opened with window.open from the launcher tile on the
 * other estate sites.
 *
 * A cross-origin navigation tears down an audio element, so no partner site can
 * host the player: it opens this window and the audio lives on the station's own
 * origin for as long as the window is open. Nothing here navigates anywhere, for
 * the same reason.
 *
 * The root layout drops the site chrome for /popout, so this is the whole document.
 */
export default async function Page() {
  let name = "GnomeRadio";
  try {
    name = (await loadStation({ slug: env.stationSlug() })).station.name;
  } catch (err) {
    if (!(err instanceof StationNotFound)) throw err;
  }

  return (
    <main id="main" className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-4 p-4">
      <StationPlayer stationName={name} variant="popout" />
    </main>
  );
}
