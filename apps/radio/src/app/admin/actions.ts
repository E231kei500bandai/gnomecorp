"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";

import { getBucket } from "@gnomecorp/bucket";
import { prisma } from "@/lib/db";
import { getCurrentUser, requireWrite, type SessionUser } from "@/lib/auth";
import { can, type Area } from "@/lib/rbac";
import { audit } from "@/lib/audit";
import { assertCleanFields } from "@/lib/copy-guard";
import { setSetting, SETTING_KEYS, type SettingKey } from "@/lib/settings";
import { bumpClearanceVersion } from "@/lib/radio/clearance";
import { compileHour, compileHorizon } from "@/lib/radio/compile";
import { publishHour } from "@/lib/radio/publish";
import { loadStation } from "@/lib/radio/station";
import { isValidTimeZone } from "@/lib/radio/time";
import type { AdminActionState } from "@/components/admin/forms";
import type { AssetKind, EndType, RuleKind, SourceType, TrackState } from "@/generated/prisma/enums";

/**
 * Every studio mutation. One file, so the list of things the crew can change to the
 * station is readable in one sitting.
 *
 * The shape is fixed: requireWrite(area) FIRST, because it re-reads the role from
 * the database and throws, then the write, then audit(actor, "radio.x.y", detail).
 * Hiding a control in the UI is decoration; this is the boundary.
 */

// --- plumbing ---

/** redirect() and notFound() signal through a thrown error. Swallowing one turns a
 *  sign-in bounce into a red message that says "NEXT_REDIRECT". */
function isFrameworkError(e: unknown): boolean {
  const digest = (e as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && digest.startsWith("NEXT_");
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function guarded(
  area: Area,
  run: (user: SessionUser) => Promise<AdminActionState>,
): Promise<AdminActionState> {
  try {
    const user = await requireWrite(area);
    return await run(user);
  } catch (e) {
    if (isFrameworkError(e)) throw e;
    return { error: message(e) };
  }
}

function str(fd: FormData, name: string): string {
  const v = fd.get(name);
  return typeof v === "string" ? v.trim() : "";
}

function optional(fd: FormData, name: string): string | null {
  const v = str(fd, name);
  return v === "" ? null : v;
}

function bool(fd: FormData, name: string): boolean {
  return fd.get(name) !== null;
}

function intOr(fd: FormData, name: string, fallback: number): number {
  const n = Number(str(fd, name));
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function intOrNull(fd: FormData, name: string): number | null {
  const raw = str(fd, name);
  if (raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function floatOrNull(fd: FormData, name: string): number | null {
  const raw = str(fd, name);
  if (raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function list(fd: FormData, name: string): string[] {
  return str(fd, name)
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/**
 * Separation keys are normalised so the scheduler never has to work out that
 * "DJ Gnome" and "dj_gnome" are the same person. Derived rather than typed, because
 * a key typed by hand is a key that will differ by a space one day.
 */
function separationKey(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 120);
}

async function stationId(): Promise<string> {
  return (await loadStation({})).station.id;
}

// --- library: metadata, markers, state ---

export async function updateTrackAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("library", async (user) => {
    const id = str(fd, "id");
    const title = str(fd, "title");
    if (!id) return { error: "No track." };
    if (!title) return { error: "A title is required." };

    const credit = str(fd, "onAirCreditName");
    const notes = optional(fd, "notes");
    const qcNote = optional(fd, "qcNote");
    assertCleanFields({ title, "credit name": credit, notes, "QC note": qcNote });

    const track = await prisma.track.findUnique({
      where: { id },
      select: { artist: { select: { creditName: true } } },
    });
    if (!track) return { error: "No such track." };

    const artistSource = credit || track.artist?.creditName || "";
    const daypartStart = intOrNull(fd, "daypartStart");
    const daypartEnd = intOrNull(fd, "daypartEnd");
    if ((daypartStart === null) !== (daypartEnd === null)) {
      return { error: "A daypart needs both a start hour and an end hour." };
    }

    await prisma.track.update({
      where: { id },
      data: {
        title,
        onAirCreditName: credit,
        notes,
        qcNote,
        kind: str(fd, "kind") as AssetKind,
        category: optional(fd, "category"),
        poolTag: optional(fd, "poolTag"),
        energy: intOrNull(fd, "energy"),
        era: optional(fd, "era"),
        mood: list(fd, "mood"),
        weight: clamp(intOr(fd, "weight", 100), 1, 1000),
        requestable: bool(fd, "requestable"),
        isSatirical: bool(fd, "isSatirical"),
        namedPlayerUuids: list(fd, "namedPlayerUuids").map((s) => s.toLowerCase()),
        pairedTrackId: optional(fd, "pairedTrackId"),
        daypartStart: daypartStart === null ? null : clamp(daypartStart, 0, 23),
        daypartEnd: daypartEnd === null ? null : clamp(daypartEnd, 0, 23),
        separationArtistKey: str(fd, "separationArtistKey") || separationKey(artistSource),
        separationTitleKey: str(fd, "separationTitleKey") || separationKey(title),
      },
    });

    await audit(user, "radio.track.update", { id, title });
    revalidatePath(`/admin/tracks/${id}`);
    revalidatePath("/admin/music");
    revalidatePath("/admin/voice");
    return { message: "Saved." };
  });
}

/**
 * Cue points from the marker editor.
 *
 * markersVerifiedAt is the whole point of the screen: unset means the numbers came
 * out of the detector and are approximate, set means a human watched the waveform
 * and agreed. The compiler treats introMs of 0 as a cold intro rather than as an
 * error, so zero is a legitimate saved value here.
 */
export async function updateMarkersAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("library", async (user) => {
    const id = str(fd, "id");
    if (!id) return { error: "No track." };

    const track = await prisma.track.findUnique({ where: { id }, select: { durationMs: true } });
    if (!track) return { error: "No such track." };
    const duration = track.durationMs ?? 0;

    const cueInMs = clamp(intOr(fd, "cueInMs", 0), 0, duration);
    const cueOutMs = intOrNull(fd, "cueOutMs");
    const introMs = clamp(intOr(fd, "introMs", 0), 0, duration);
    const outroMs = intOrNull(fd, "outroMs");
    const segueStartMs = intOrNull(fd, "segueStartMs");

    if (cueOutMs !== null && cueOutMs <= cueInMs) return { error: "Cue out must sit after cue in." };
    if (outroMs !== null && outroMs <= introMs) return { error: "The ramp must start after the post." };

    await prisma.track.update({
      where: { id },
      data: {
        cueInMs,
        cueOutMs: cueOutMs === null ? null : clamp(cueOutMs, 0, duration),
        introMs,
        outroMs: outroMs === null ? null : clamp(outroMs, 0, duration),
        segueStartMs: segueStartMs === null ? null : clamp(segueStartMs, 0, duration),
        endType: str(fd, "endType") as EndType,
        coldIntro: introMs === 0 || bool(fd, "coldIntro"),
        markersVerifiedAt: new Date(),
      },
    });

    await audit(user, "radio.track.markers", { id, cueInMs, cueOutMs, introMs, outroMs });
    revalidatePath(`/admin/tracks/${id}`);
    return { message: "Markers verified." };
  });
}

export async function setTrackStateAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("library", async (user) => {
    const id = str(fd, "id");
    const state = str(fd, "state") as TrackState;
    if (!id || !state) return { error: "No track or state." };
    if (state === "PULLED" || state === "RIGHTS_HOLD") {
      return { error: "Use the pull control, so clearance is bumped with it." };
    }

    await prisma.track.update({ where: { id }, data: { state } });
    await audit(user, "radio.track.state", { id, state });
    revalidatePath(`/admin/tracks/${id}`);
    revalidatePath("/admin/music");
    revalidatePath("/admin/voice");
    return { message: `Now ${state.toLowerCase().replace(/_/g, " ")}.` };
  });
}

/**
 * Take a track off air now.
 *
 * The state write alone is not enough: playout checks clearance at the moment an
 * element starts, against a set cached for ten seconds behind a version counter.
 * Bumping the counter is what makes the pull land inside one poll rather than at the
 * next recompile, which could be forty minutes away.
 */
export async function pullTrackAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("library", async (user) => {
    const id = str(fd, "id");
    const reason = str(fd, "reason");
    const hold = str(fd, "mode") === "hold";
    if (!id) return { error: "No track." };
    if (!reason) return { error: "A reason is required." };
    assertCleanFields({ reason });

    await prisma.track.update({
      where: { id },
      data: {
        state: hold ? "RIGHTS_HOLD" : "PULLED",
        pulledAt: new Date(),
        pulledBy: user.id,
        pulledReason: reason,
      },
    });
    const version = await bumpClearanceVersion();

    await audit(user, "radio.track.pull", { id, hold, reason, clearanceVersion: version });
    revalidatePath(`/admin/tracks/${id}`);
    revalidatePath("/admin/music");
    revalidatePath("/admin/voice");
    return { message: hold ? "Held. Off air within one poll." : "Pulled. Off air within one poll." };
  });
}

export async function restoreTrackAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("library", async (user) => {
    const id = str(fd, "id");
    if (!id) return { error: "No track." };

    await prisma.track.update({
      where: { id },
      data: { state: "READY", pulledAt: null, pulledBy: null, pulledReason: null },
    });
    await bumpClearanceVersion();

    await audit(user, "radio.track.restore", { id });
    revalidatePath(`/admin/tracks/${id}`);
    revalidatePath("/admin/music");
    revalidatePath("/admin/voice");
    return { message: "Back in rotation." };
  });
}

// --- ingest ---

const MAX_UPLOAD_BYTES = 600 * 1024 * 1024;

/** Bucket keys are constrained (see packages/bucket assertSafeKey), and a filename
 *  out of a DAW carries spaces, brackets and worse. */
function safeName(name: string): string {
  const cleaned = name
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-.]+/, "")
    .slice(0, 120);
  return cleaned || "upload";
}

export interface PresignedIngest {
  ok: boolean;
  error?: string;
  key?: string;
  url?: string;
  headers?: Record<string, string>;
}

/**
 * Mint a direct-to-bucket upload URL.
 *
 * Not a form action: the browser PUTs the bytes straight at the bucket, so no audio
 * ever passes through a route handler here. That rule is what keeps egress at zero
 * dollars a gigabyte, and it is easier to keep than to restore.
 */
export async function presignIngestUploadAction(input: {
  filename: string;
  contentType: string;
  bytes: number;
}): Promise<PresignedIngest> {
  try {
    await requireWrite("library");
  } catch (e) {
    if (isFrameworkError(e)) throw e;
    return { ok: false, error: message(e) };
  }
  if (!Number.isFinite(input.bytes) || input.bytes <= 0) return { ok: false, error: "Empty file." };
  if (input.bytes > MAX_UPLOAD_BYTES) {
    return { ok: false, error: `Over the ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB cap.` };
  }

  const key = `incoming/${randomUUID()}/${safeName(input.filename)}`;
  try {
    const signed = await getBucket().presignPut(key, {
      contentType: input.contentType || "application/octet-stream",
      maxBytes: MAX_UPLOAD_BYTES,
      ttlSeconds: 3600,
    });
    return { ok: true, key, url: signed.url, headers: signed.headers };
  } catch (e) {
    return { ok: false, error: message(e) };
  }
}

/**
 * Register a bucket object as an asset and queue the render.
 *
 * Nothing here reads the audio. The worker's runAudioJobs job probes, measures,
 * archives the master and writes both air renditions, and every timing and loudness
 * column on the row comes from that pass rather than from this form.
 */
export async function registerAssetAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("library", async (user) => {
    const sourceKey = str(fd, "sourceKey");
    const title = str(fd, "title");
    const kind = (str(fd, "kind") || "MUSIC") as AssetKind;
    if (!sourceKey) return { error: "No source key." };
    if (!title) return { error: "A title is required." };

    const credit = str(fd, "onAirCreditName");
    assertCleanFields({ title, "credit name": credit });

    const head = await getBucket().head(sourceKey);
    if (!head) return { error: `No object at ${sourceKey}.` };

    const sid = await stationId();
    const track = await prisma.track.create({
      data: {
        stationId: sid,
        kind,
        state: "UPLOADED",
        title,
        onAirCreditName: credit,
        category: optional(fd, "category"),
        poolTag: optional(fd, "poolTag"),
        bytes: head.bytes,
        separationArtistKey: separationKey(credit),
        separationTitleKey: separationKey(title),
      },
      select: { id: true },
    });
    await prisma.audioJob.create({ data: { kind: "RENDER", trackId: track.id, sourceKey } });

    await audit(user, "radio.ingest.register", { trackId: track.id, sourceKey, kind, bytes: head.bytes });
    revalidatePath("/admin/music/add");
    revalidatePath("/admin/voice/add");
    revalidatePath("/admin/music");
    revalidatePath("/admin/voice");
    return { message: `Queued ${title}.` };
  });
}

export async function rerenderTrackAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("library", async (user) => {
    const trackId = str(fd, "id");
    if (!trackId) return { error: "No track." };

    const track = await prisma.track.findUnique({ where: { id: trackId }, select: { masterKey: true } });
    if (!track) return { error: "No such track." };
    if (!track.masterKey) return { error: "No master to re-render from." };

    await prisma.audioJob.create({
      data: { kind: "RERENDER", trackId, sourceKey: track.masterKey },
    });
    await audit(user, "radio.track.rerender", { trackId });
    revalidatePath("/admin/music/add");
    revalidatePath("/admin/voice/add");
    revalidatePath(`/admin/tracks/${trackId}`);
    return { message: "Re-render queued." };
  });
}

/** Return a failed or quarantined job to the queue. A deterministic failure will
 *  fail identically unless the source changed, which is why the screen says so. */
export async function requeueJobAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("library", async (user) => {
    const id = str(fd, "id");
    if (!id) return { error: "No job." };

    const updated = await prisma.audioJob.updateMany({
      where: { id, state: { in: ["FAILED", "QUARANTINED"] } },
      data: { state: "QUEUED", nextAttemptAt: new Date(), lockedAt: null, lockedBy: null, finishedAt: null },
    });
    if (updated.count !== 1) return { error: "Only a failed or quarantined job can be requeued." };

    await audit(user, "radio.job.requeue", { id });
    revalidatePath("/admin/music/add");
    revalidatePath("/admin/voice/add");
    return { message: "Requeued." };
  });
}

export async function cancelJobAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("library", async (user) => {
    const id = str(fd, "id");
    if (!id) return { error: "No job." };

    const updated = await prisma.audioJob.updateMany({
      where: { id, state: { in: ["QUEUED", "QUARANTINED"] } },
      data: { state: "FAILED", error: "cancelled by operator", finishedAt: new Date(), deterministic: true },
    });
    if (updated.count !== 1) return { error: "Only a queued or quarantined job can be cancelled." };

    await audit(user, "radio.job.cancel", { id });
    revalidatePath("/admin/music/add");
    revalidatePath("/admin/voice/add");
    return { message: "Cancelled." };
  });
}

// --- review ---

export async function claimReviewAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("review", async (user) => {
    const id = str(fd, "id");
    if (!id) return { error: "No track." };

    const updated = await prisma.track.updateMany({
      where: { id, state: { in: ["PENDING_REVIEW", "CHANGES_REQUESTED"] } },
      data: { state: "IN_REVIEW" },
    });
    if (updated.count !== 1) return { error: "Already claimed or past review." };

    await audit(user, "radio.review.claim", { id });
    revalidatePath("/admin/music");
    return { message: "Claimed." };
  });
}

export async function decideReviewAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("review", async (user) => {
    const id = str(fd, "id");
    const decision = str(fd, "decision");
    const note = optional(fd, "note");
    if (!id) return { error: "No track." };
    assertCleanFields({ note });

    const track = await prisma.track.findUnique({
      where: { id },
      select: { airOpusKey: true, airAacKey: true, durationMs: true },
    });
    if (!track) return { error: "No such track." };

    if (decision === "approve") {
      // A track with no rendition and no duration is not schedulable, and letting it
      // into READY means the compiler skips it silently forever.
      if (!track.airOpusKey && !track.airAacKey) return { error: "No air rendition yet. Render it first." };
      if (!track.durationMs) return { error: "No measured duration yet." };
      const category = optional(fd, "category");
      await prisma.track.update({
        where: { id },
        data: { state: "READY", category, qcNote: note },
      });
      await audit(user, "radio.review.approve", { id, category });
      revalidatePath("/admin/music");
      revalidatePath("/admin/music");
    revalidatePath("/admin/voice");
      return { message: "Approved and in rotation." };
    }

    if (decision === "changes") {
      if (!note) return { error: "Say what needs changing." };
      await prisma.track.update({ where: { id }, data: { state: "CHANGES_REQUESTED", qcNote: note } });
      await audit(user, "radio.review.changes", { id, note });
      revalidatePath("/admin/music");
      return { message: "Bounced back to the artist." };
    }

    if (decision === "reject") {
      if (!note) return { error: "A rejection needs a reason." };
      await prisma.track.update({ where: { id }, data: { state: "REJECTED", qcNote: note } });
      await audit(user, "radio.review.reject", { id, note });
      revalidatePath("/admin/music");
      return { message: "Rejected." };
    }

    return { error: "Unknown decision." };
  });
}

// --- programming: clocks ---

export async function saveClockAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("programming", async (user) => {
    const id = optional(fd, "id");
    const name = str(fd, "name");
    const notes = optional(fd, "notes");
    if (!name) return { error: "A clock needs a name." };
    assertCleanFields({ name, notes });

    const active = bool(fd, "active");
    if (id) {
      await prisma.clock.update({ where: { id }, data: { name, notes, active } });
      await audit(user, "radio.clock.update", { id, name, active });
    } else {
      const created = await prisma.clock.create({
        data: { stationId: await stationId(), name, notes, active },
        select: { id: true },
      });
      await audit(user, "radio.clock.create", { id: created.id, name });
    }
    revalidatePath("/admin/schedule");
    revalidatePath("/admin/schedule/sounds/[id]", "page");
    revalidatePath("/admin/schedule");
    return { message: "Saved." };
  });
}

export async function deleteClockAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("programming", async (user) => {
    const id = str(fd, "id");
    if (!id) return { error: "No clock." };

    const slots = await prisma.gridSlot.count({ where: { clockId: id } });
    if (slots > 0) return { error: `Still on the grid in ${slots} hour${slots === 1 ? "" : "s"}.` };

    await prisma.clock.delete({ where: { id } });
    await audit(user, "radio.clock.delete", { id });
    revalidatePath("/admin/schedule");
    revalidatePath("/admin/schedule/sounds/[id]", "page");
    return { message: "Deleted." };
  });
}

function positionData(fd: FormData) {
  const sourceType = str(fd, "sourceType") as SourceType;
  const kind = optional(fd, "kind");
  const hardTimeMinute = intOrNull(fd, "hardTimeMinute");
  return {
    sourceType,
    kind: (kind as AssetKind | null) ?? null,
    category: sourceType === "CATEGORY" ? optional(fd, "category") : null,
    poolTag: sourceType === "POOL" ? optional(fd, "poolTag") : null,
    trackId: sourceType === "ASSET" ? optional(fd, "trackId") : null,
    allowTalkover: bool(fd, "allowTalkover"),
    avails: sourceType === "BREAK" ? clamp(intOr(fd, "avails", 2), 1, 12) : null,
    unitSeconds: sourceType === "BREAK" ? clamp(intOr(fd, "unitSeconds", 30), 5, 180) : null,
    hardTimeMinute: hardTimeMinute === null ? null : clamp(hardTimeMinute, 0, 59),
  };
}

export async function addPositionAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("programming", async (user) => {
    const clockId = str(fd, "clockId");
    if (!clockId) return { error: "No clock." };

    const last = await prisma.clockPosition.findFirst({
      where: { clockId },
      orderBy: { ordinal: "desc" },
      select: { ordinal: true },
    });
    const data = positionData(fd);
    const created = await prisma.clockPosition.create({
      data: { clockId, ordinal: (last?.ordinal ?? -1) + 1, ...data },
      select: { id: true, ordinal: true },
    });

    await audit(user, "radio.clock.position.add", { clockId, ...created, sourceType: data.sourceType });
    revalidatePath("/admin/schedule");
    revalidatePath("/admin/schedule/sounds/[id]", "page");
    return { message: "Added." };
  });
}

export async function updatePositionAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("programming", async (user) => {
    const id = str(fd, "id");
    if (!id) return { error: "No position." };

    await prisma.clockPosition.update({ where: { id }, data: positionData(fd) });
    await audit(user, "radio.clock.position.update", { id });
    revalidatePath("/admin/schedule");
    revalidatePath("/admin/schedule/sounds/[id]", "page");
    return { message: "Saved." };
  });
}

/**
 * Move a position up or down.
 *
 * (clockId, ordinal) is unique, so a plain swap collides mid-statement. Parking one
 * row on a negative ordinal inside the transaction is the cheap way through.
 */
export async function movePositionAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("programming", async (user) => {
    const id = str(fd, "id");
    const dir = str(fd, "dir") === "up" ? -1 : 1;
    if (!id) return { error: "No position." };

    const self = await prisma.clockPosition.findUnique({ where: { id }, select: { clockId: true, ordinal: true } });
    if (!self) return { error: "No such position." };

    const neighbour = await prisma.clockPosition.findFirst({
      where: {
        clockId: self.clockId,
        ordinal: dir < 0 ? { lt: self.ordinal } : { gt: self.ordinal },
      },
      orderBy: { ordinal: dir < 0 ? "desc" : "asc" },
      select: { id: true, ordinal: true },
    });
    if (!neighbour) return { message: "Already at the end." };

    await prisma.$transaction([
      prisma.clockPosition.update({ where: { id }, data: { ordinal: -1 } }),
      prisma.clockPosition.update({ where: { id: neighbour.id }, data: { ordinal: self.ordinal } }),
      prisma.clockPosition.update({ where: { id }, data: { ordinal: neighbour.ordinal } }),
    ]);

    await audit(user, "radio.clock.position.move", { id, from: self.ordinal, to: neighbour.ordinal });
    revalidatePath("/admin/schedule");
    revalidatePath("/admin/schedule/sounds/[id]", "page");
    return { message: "Moved." };
  });
}

export async function deletePositionAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("programming", async (user) => {
    const id = str(fd, "id");
    if (!id) return { error: "No position." };

    const self = await prisma.clockPosition.findUnique({ where: { id }, select: { clockId: true, ordinal: true } });
    if (!self) return { error: "No such position." };

    const after = await prisma.clockPosition.findMany({
      where: { clockId: self.clockId, ordinal: { gt: self.ordinal } },
      orderBy: { ordinal: "asc" },
      select: { id: true, ordinal: true },
    });

    // Ascending, so each target ordinal has already been vacated by the row before it.
    await prisma.$transaction([
      prisma.clockPosition.delete({ where: { id } }),
      ...after.map((p) => prisma.clockPosition.update({ where: { id: p.id }, data: { ordinal: p.ordinal - 1 } })),
    ]);

    await audit(user, "radio.clock.position.delete", { id, clockId: self.clockId });
    revalidatePath("/admin/schedule");
    revalidatePath("/admin/schedule/sounds/[id]", "page");
    return { message: "Removed." };
  });
}

// --- programming: grid ---

/**
 * The whole 168-hour assignment, saved in one statement.
 *
 * Per-cell writes would be 168 round trips and 168 audit rows for one editing
 * session. The matrix arrives as JSON from the client editor and replaces the
 * station's grid outright, which is also what makes clearing an hour expressible.
 */
export async function saveGridAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("programming", async (user) => {
    const raw = str(fd, "matrix");
    if (!raw) return { error: "Nothing to save." };

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { error: "The grid did not parse." };
    }
    if (!Array.isArray(parsed)) return { error: "The grid did not parse." };

    const sid = await stationId();
    const clocks = await prisma.clock.findMany({ where: { stationId: sid }, select: { id: true } });
    const known = new Set(clocks.map((c) => c.id));

    const slots: { stationId: string; dow: number; hour: number; clockId: string }[] = [];
    for (const entry of parsed as { dow?: unknown; hour?: unknown; clockId?: unknown }[]) {
      const dow = Number(entry?.dow);
      const hour = Number(entry?.hour);
      const clockId = typeof entry?.clockId === "string" ? entry.clockId : "";
      if (!Number.isInteger(dow) || dow < 0 || dow > 6) continue;
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) continue;
      if (!known.has(clockId)) continue;
      slots.push({ stationId: sid, dow, hour, clockId });
    }

    await prisma.$transaction([
      prisma.gridSlot.deleteMany({ where: { stationId: sid } }),
      prisma.gridSlot.createMany({ data: slots }),
    ]);

    await audit(user, "radio.grid.save", { assigned: slots.length, cleared: 168 - slots.length });
    revalidatePath("/admin/schedule");
    revalidatePath("/admin/engine/log");
    revalidatePath("/admin");
    return { message: `${slots.length} of 168 hours assigned.` };
  });
}

// --- programming: categories, rules, station ---

export async function saveCategoryAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("programming", async (user) => {
    const id = optional(fd, "id");
    const code = str(fd, "code").toUpperCase();
    const name = str(fd, "name");
    if (!code) return { error: "A category needs a code." };
    if (!/^[A-Z0-9_]{1,24}$/.test(code)) return { error: "Codes are letters, digits and underscores." };
    assertCleanFields({ name });

    const daypartStart = intOrNull(fd, "daypartStart");
    const daypartEnd = intOrNull(fd, "daypartEnd");
    const data = {
      code,
      name: name || code,
      targetTurnoverHours: intOrNull(fd, "targetTurnoverHours"),
      historyDepth: clamp(intOr(fd, "historyDepth", 8), 0, 200),
      daypartStart: daypartStart === null ? null : clamp(daypartStart, 0, 23),
      daypartEnd: daypartEnd === null ? null : clamp(daypartEnd, 0, 23),
      sortOrder: intOr(fd, "sortOrder", 0),
    };

    if (id) {
      await prisma.category.update({ where: { id }, data });
      await audit(user, "radio.category.update", { id, code });
    } else {
      const created = await prisma.category.create({
        data: { stationId: await stationId(), ...data },
        select: { id: true },
      });
      await audit(user, "radio.category.create", { id: created.id, code });
    }
    revalidatePath("/admin/schedule");
    revalidatePath("/admin/schedule/sounds/[id]", "page");
    return { message: "Saved." };
  });
}

export async function deleteCategoryAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("programming", async (user) => {
    const id = str(fd, "id");
    if (!id) return { error: "No category." };

    const category = await prisma.category.findUnique({ where: { id }, select: { code: true, stationId: true } });
    if (!category) return { error: "No such category." };

    const tracks = await prisma.track.count({ where: { stationId: category.stationId, category: category.code } });
    if (tracks > 0) return { error: `${tracks} track${tracks === 1 ? " is" : "s are"} still in ${category.code}.` };

    await prisma.category.delete({ where: { id } });
    await audit(user, "radio.category.delete", { id, code: category.code });
    revalidatePath("/admin/schedule");
    revalidatePath("/admin/schedule/sounds/[id]", "page");
    return { message: "Deleted." };
  });
}

export async function saveRuleAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("programming", async (user) => {
    const id = optional(fd, "id");
    const kind = str(fd, "kind") as RuleKind;
    if (!kind) return { error: "No rule kind." };

    const data = {
      kind,
      value: clamp(intOr(fd, "value", 60), 0, 100_000),
      scopeCategory: optional(fd, "scopeCategory"),
      breakable: bool(fd, "breakable"),
      enabled: bool(fd, "enabled"),
      sortOrder: intOr(fd, "sortOrder", 0),
    };

    if (id) {
      await prisma.rule.update({ where: { id }, data });
      await audit(user, "radio.rule.update", { id, ...data });
    } else {
      const created = await prisma.rule.create({
        data: { stationId: await stationId(), ...data },
        select: { id: true },
      });
      await audit(user, "radio.rule.create", { id: created.id, ...data });
    }
    revalidatePath("/admin/schedule");
    revalidatePath("/admin/schedule/sounds/[id]", "page");
    return { message: "Saved." };
  });
}

export async function deleteRuleAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("programming", async (user) => {
    const id = str(fd, "id");
    if (!id) return { error: "No rule." };
    await prisma.rule.delete({ where: { id } });
    await audit(user, "radio.rule.delete", { id });
    revalidatePath("/admin/schedule");
    revalidatePath("/admin/schedule/sounds/[id]", "page");
    return { message: "Deleted." };
  });
}

export async function saveStationAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("programming", async (user) => {
    const name = str(fd, "name");
    const timezone = str(fd, "timezone");
    if (!name) return { error: "The station needs a name." };
    if (!isValidTimeZone(timezone)) return { error: `Unknown timezone: ${timezone}` };
    assertCleanFields({ name });

    const sid = await stationId();
    const data = {
      name,
      timezone,
      logHorizonHours: clamp(intOr(fd, "logHorizonHours", 6), 1, 48),
      talkoverChance: clamp(floatOrNull(fd, "talkoverChance") ?? 0.3, 0, 1),
      talkStalenessDays: clamp(intOr(fd, "talkStalenessDays", 30), 1, 3650),
      artistSepMinutes: clamp(intOr(fd, "artistSepMinutes", 60), 0, 100_000),
      titleSepMinutes: clamp(intOr(fd, "titleSepMinutes", 240), 0, 100_000),
      lufsTarget: clamp(floatOrNull(fd, "lufsTarget") ?? -16, -40, 0),
      truePeakDbtp: clamp(floatOrNull(fd, "truePeakDbtp") ?? -1.5, -20, 0),
    };
    await prisma.station.update({ where: { id: sid }, data });

    await audit(user, "radio.station.update", data);
    revalidatePath("/admin/schedule");
    revalidatePath("/admin/schedule/sounds/[id]", "page");
    revalidatePath("/admin");
    return { message: "Saved. The compiler picks it up on the next hour." };
  });
}

// --- log ---

export async function recompileHourAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("log", async (user) => {
    const hourKey = str(fd, "hourKey");
    if (!hourKey) return { error: "No hour." };

    try {
      const result = await compileHour({ hourKey });
      await audit(user, "radio.log.recompile", {
        hourKey,
        itemCount: result.itemCount,
        holes: result.holes,
        changed: result.changed,
      });
      revalidatePath("/admin/engine/log");
      revalidatePath("/admin");
      return {
        message: result.changed
          ? `${result.itemCount} items, ${result.holes} hole${result.holes === 1 ? "" : "s"}.`
          : "No change.",
      };
    } catch (e) {
      if (isFrameworkError(e)) throw e;
      return { error: `Compile failed: ${message(e)}` };
    }
  });
}

export async function compileHorizonAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("log", async (user) => {
    const hours = intOrNull(fd, "hours");
    try {
      const results = await compileHorizon({ hours: hours ?? undefined });
      const holes = results.reduce((a, r) => a + r.holes, 0);
      await audit(user, "radio.log.compileHorizon", { hours: results.length, holes });
      revalidatePath("/admin/engine/log");
      revalidatePath("/admin");
      return { message: `${results.length} hours compiled, ${holes} hole${holes === 1 ? "" : "s"}.` };
    } catch (e) {
      if (isFrameworkError(e)) throw e;
      return { error: `Compile failed: ${message(e)}` };
    }
  });
}

export async function publishHourAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("log", async (user) => {
    const hourKey = str(fd, "hourKey");
    if (!hourKey) return { error: "No hour." };

    try {
      const result = await publishHour({ hourKey });
      await audit(user, "radio.log.publish", { hourKey, reason: result.reason, epochBumped: result.epochBumped });
      revalidatePath("/admin/engine/log");
      return { message: `${result.reason} (${result.itemCount} items).` };
    } catch (e) {
      if (isFrameworkError(e)) throw e;
      return { error: `Publish failed: ${message(e)}` };
    }
  });
}

/** Pin holds an item at its air time across every later recompile. */
export async function pinItemAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("log", async (user) => {
    const id = str(fd, "id");
    const pinned = str(fd, "pinned") === "true";
    if (!id) return { error: "No item." };

    const item = await prisma.logItem.update({
      where: { id },
      data: { pinned },
      select: { hourKey: true, ordinal: true },
    });
    await audit(user, "radio.log.pin", { id, pinned, ...item });
    revalidatePath("/admin/engine/log");
    revalidatePath("/admin");
    return { message: pinned ? "Pinned." : "Unpinned." };
  });
}

/**
 * Retract a single item without re-timing anything after it.
 *
 * The client plays filler for the item's own duration and holds silence for any
 * remainder, so the absolute clock survives. Shortening the log instead would slide
 * every later start time and put every listener a different distance out of sync.
 */
export async function dropItemAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("log", async (user) => {
    const id = str(fd, "id");
    const reason = str(fd, "reason") || "dropped by the operator";
    if (!id) return { error: "No item." };
    assertCleanFields({ reason });

    const updated = await prisma.logItem.updateMany({
      where: { id, droppedAt: null },
      data: { droppedAt: new Date(), droppedReason: reason, version: { increment: 1 } },
    });
    if (updated.count !== 1) return { error: "Already dropped." };

    await audit(user, "radio.log.drop", { id, reason });
    revalidatePath("/admin/engine/log");
    revalidatePath("/admin");
    return { message: "Dropped. Republish the hour to push it to held clients." };
  });
}

// --- ops ---

export async function toggleSettingAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded("ops", async (user) => {
    const key = str(fd, "key") as SettingKey;
    const value = str(fd, "value");
    if (!SETTING_KEYS.includes(key)) return { error: `Unknown switch: ${key}` };
    if (value !== "true" && value !== "false") return { error: "A switch is true or false." };

    await setSetting(key, value, user.id);
    revalidatePath("/admin/engine");
    revalidatePath("/admin");
    return { message: value === "true" ? "Paused." : "Running." };
  });
}

/** Force every process to drop its cached cleared set on the next poll. The pull
 *  path does this already; this is for when a state was changed some other way.
 *  Both arguments are unused and both must stay: the shape is what useActionState
 *  calls with. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function bumpClearanceAction(_prev: AdminActionState, _fd: FormData): Promise<AdminActionState> {
  return guarded("ops", async (user) => {
    const version = await bumpClearanceVersion();
    await audit(user, "radio.clearance.bump", { version });
    revalidatePath("/admin/engine");
    return { message: `Clearance now at ${version}.` };
  });
}

/**
 * A presigned audition URL for the studio's shared play channel. Read-gated by
 * hand rather than through guarded(): listening is a read, and it must work for
 * a reviewer who cannot write the library.
 */
export async function auditionUrlAction(trackId: string): Promise<{ url: string } | { error: string }> {
  const user = await getCurrentUser();
  if (!user || !can(user.role, "library", "read")) return { error: "No access." };
  try {
    const ctx = await loadStation({});
    const track = await prisma.track.findUnique({
      where: { id: trackId },
      select: { stationId: true, airOpusKey: true, airAacKey: true },
    });
    if (!track || track.stationId !== ctx.station.id) return { error: "Unknown track." };
    const key = track.airOpusKey ?? track.airAacKey;
    if (!key) return { error: "No air rendition." };
    return { url: await getBucket().presignGet(key) };
  } catch (e) {
    if (isFrameworkError(e)) throw e;
    return { error: message(e) };
  }
}
