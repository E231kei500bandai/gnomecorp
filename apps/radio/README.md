# GnomeRadio

A linear, always-on radio station for DemocracyCraft. Community-composed music, station imaging, DJ talkback over song intros, and sponsor breaks, on one shared timeline so every listener hears the same second of the same track. Produced entirely in house: listeners listen, and the crew does everything else.

Runs locally. Not deployed anywhere yet.

## Run it

Three terminals, or run the worker and the dev server side by side.

```bash
npm run seed -w gnomeradio
```

Creates the station, four rotation categories, separation rules, two clocks, a full 24x7 grid, and a catalogue of synthesised tracks and imaging. Every file goes through the real render pipeline, so the seeded library carries genuine measured loudness, cue points and waveform peaks. It is idempotent, so running it again is safe.

```bash
npm run worker -w gnomeradio
```

Compiles the log ahead of air, publishes hour manifests, re-mints presigned URLs, records what actually aired, drains the render queue, and reports health. Leave it running.

```bash
npm run dev -w gnomeradio
```

The station is at http://localhost:3000. Press Listen.

## What you should see

The player joins mid-track, wherever the shared clock says the station currently is, and shows what is playing, how far in, and what is next. Open a second browser and it lands on the same second of the same track, because both did the same arithmetic rather than being fed by a server. There is nothing else on the public site.

The studio is at http://localhost:3000/admin. Sign in with **Continue as local operator**, which exists only when `RADIO_DEV_AUTH=1` and is refused under `NODE_ENV=production`. The on-air monitor shows now playing with elapsed and remaining, the countdown to the post, the next three items, log depth against the horizon, the current clock and grid cell, and the kill switches.

## Prerequisites

**Postgres.** A dedicated local cluster, no Docker:

```bash
pg_ctl -D ./devdb/radio -l ./devdb/radio.log -o "-p 5433 -c listen_addresses=localhost" start
```

It listens on 5433 so it does not collide with anything already on 5432. Point `DATABASE_URL` in `.env` at it. To rebuild from nothing: `npx prisma migrate reset` then seed again.

**ffmpeg and ffprobe** on PATH. Everything else installs with `npm install` from the repo root.

## How it works

There is no stream and no encoder. A worker compiles a log of items with absolute start instants and publishes each hour as a static JSON manifest. The client measures its clock offset against `/api/now`, works out which item covers this moment and how far into it we are, and seeks there in an immutable audio file. Being in sync is arithmetic, not buffering.

That has three consequences worth knowing before you change anything:

- **A listener's own clock being wrong does not matter.** The offset handshake takes three samples and uses the median, so a machine an hour out still plays in sync.
- **The station survives the app being down.** A client holds up to an hour of schedule, and the evergreen fallback loop is a pure function of wall clock cached in localStorage.
- **Audio bytes must never go through a route handler in production.** Bucket egress is free, service egress is metered. `src/app/media/[...key]/route.ts` is the one deliberate exception and exists only because local development has no bucket domain.

## Layout

```
src/lib/radio/     time (hour keys, seq), manifest contract, station config,
                   select (rotation + separation), compile, publish, clearance
src/components/player/  the clock maths (tested) and the player itself
src/worker/        the job scheduler and one file per job
src/app/           the station, the public pages, and /admin (the studio)
packages/audio     sniff, probe, analyse, encode, peaks. Pure, no database.
packages/bucket    object storage behind one seam. Local driver by default.
```

The audio pipeline works around a number of ffmpeg traps; read the comments in `src/lib/radio/` and `packages/audio` before changing the pipeline or the compiler.

## Tests

```bash
npm test -w gnomeradio
```

The compiler tests run against the local database and prove the things that are easy to get quietly wrong: that recompiling an hour reproduces it exactly, that a track already scheduled later in the log is not picked again now, that an unsatisfiable rule leaves a visible hole rather than a silent random pick, and that talkover lands right-aligned to the post and is dropped rather than truncated when it will not fit.

The audio tests in `packages/audio` run real ffmpeg over real generated fixtures.

## Replacing the placeholder audio

The seeded catalogue is synthesised tones. It exists so the station plays on a fresh clone, and it is not music. Real content goes in through the studio at `/admin/ingest`, for music and imaging alike. Anything loaded gets sniffed by magic bytes, probed, loudness-normalised to the station target, rendered to two air formats, and analysed for cue points before it can be scheduled.

The station is produced entirely in house. Listeners listen and nothing else: the public site is the player, with no account, no submissions, no requests and no catalogue pages.
