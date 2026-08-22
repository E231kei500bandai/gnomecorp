"use server";

import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/db";
import { requireWrite } from "@/lib/auth";
import type { SessionUser } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { loadStation } from "@/lib/radio/station";
import { AssetKind } from "@/generated/prisma/enums";
import type { AdminActionState } from "@/components/admin/forms";
import { addPositionAction, updatePositionAction } from "../actions";

/**
 * Thin wrappers so the schedule screens can speak in sentences ("set Breakfast on
 * weekday mornings", "play a song from Heavy") while the engine keeps its one set
 * of position writes in ../actions.ts. Nothing here invents a new mutation: the
 * range form writes grid slots the same way the old matrix save did, and the step
 * forms decode one sentence value and hand the result to the existing actions.
 */

// Same plumbing as ../actions.ts, which does not export it.

function isFrameworkError(e: unknown): boolean {
  const digest = (e as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && digest.startsWith("NEXT_");
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function guarded(run: (user: SessionUser) => Promise<AdminActionState>): Promise<AdminActionState> {
  try {
    const user = await requireWrite("programming");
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

/**
 * Set one sound across a block of the week: [days] x [from, to).
 *
 * Scoped to the block rather than replacing the whole grid, so two operators
 * shaping different dayparts of the week cannot silently undo each other the way
 * a read-merge-replace of all 168 cells would. `to` may sit at or before `from`,
 * which wraps past midnight: 22 to 6 is the overnight. An empty clockId clears
 * the block instead.
 */
export async function applySoundAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  return guarded(async (user) => {
    const clockId = str(fd, "clockId");
    const days = [...new Set(fd.getAll("days").map(Number))].filter(
      (d) => Number.isInteger(d) && d >= 0 && d <= 6,
    );
    const from = Number(str(fd, "from"));
    const to = Number(str(fd, "to"));

    if (days.length === 0) return { error: "Pick at least one day." };
    if (!Number.isInteger(from) || from < 0 || from > 23) return { error: "Pick a start hour." };
    if (!Number.isInteger(to) || to < 1 || to > 24) return { error: "Pick an end hour." };
    const span = to > from ? to - from : to + 24 - from;
    if (span <= 0 || span > 24) return { error: "From and to are the same hour." };
    const hours = Array.from({ length: span }, (_, i) => (from + i) % 24);

    const sid = (await loadStation({})).station.id;
    let name = "";
    if (clockId) {
      const clock = await prisma.clock.findFirst({
        where: { id: clockId, stationId: sid },
        select: { name: true },
      });
      if (!clock) return { error: "No such sound." };
      name = clock.name;
    }

    const cells = days.flatMap((dow) => hours.map((hour) => ({ stationId: sid, dow, hour, clockId })));
    await prisma.$transaction([
      prisma.gridSlot.deleteMany({ where: { stationId: sid, dow: { in: days }, hour: { in: hours } } }),
      ...(clockId ? [prisma.gridSlot.createMany({ data: cells })] : []),
    ]);

    await audit(user, "radio.grid.apply", { clockId: clockId || null, days, from, to, cells: cells.length });
    revalidatePath("/admin/schedule");
    revalidatePath("/admin");
    return {
      message: clockId
        ? `${cells.length} hour${cells.length === 1 ? "" : "s"} now play${cells.length === 1 ? "s" : ""} ${name}.`
        : `${cells.length} hour${cells.length === 1 ? "" : "s"} cleared.`,
    };
  });
}

interface DecodedWhat {
  sourceType: "CATEGORY" | "ASSET" | "POOL" | "BREAK";
  kind?: string;
  category?: string;
  poolTag?: string;
  trackId?: string;
}

const KINDS = new Set<string>(Object.values(AssetKind));

/**
 * One select value encodes what a step plays; the recipe editor writes it and
 * this turns it back into position fields:
 *
 *   cat:<code>          a song from that rotation
 *   catk:<kind>:<code>  a rotation draw restricted to another kind (legacy rows)
 *   pool:<kind>:<tag>   a library draw by kind, tag or both; either may be blank
 *   asset:<id>          one exact track
 *   break               an ad break; count and length ride on their own fields
 *
 * The free-text part sits last so a tag containing ":" survives the round trip.
 */
function decodeWhat(what: string): DecodedWhat | null {
  if (what === "break") return { sourceType: "BREAK" };
  const parts = what.split(":");
  const rest = (n: number) => parts.slice(n).join(":").trim();
  switch (parts[0]) {
    case "cat":
      return { sourceType: "CATEGORY", kind: "MUSIC", category: rest(1) };
    case "catk": {
      const kind = parts[1] ?? "";
      if (kind && !KINDS.has(kind)) return null;
      return { sourceType: "CATEGORY", kind, category: rest(2) };
    }
    case "pool": {
      const kind = parts[1] ?? "";
      if (kind && !KINDS.has(kind)) return null;
      return { sourceType: "POOL", kind, poolTag: rest(2) };
    }
    case "asset": {
      const id = rest(1);
      return id ? { sourceType: "ASSET", trackId: id } : null;
    }
  }
  return null;
}

/** The FormData shape addPositionAction and updatePositionAction already read. */
function positionForm(src: FormData, decoded: DecodedWhat, idField: "id" | "clockId"): FormData {
  const fd = new FormData();
  fd.set(idField, str(src, idField));
  fd.set("sourceType", decoded.sourceType);
  fd.set("kind", decoded.kind ?? "");
  fd.set("category", decoded.category ?? "");
  fd.set("poolTag", decoded.poolTag ?? "");
  fd.set("trackId", decoded.trackId ?? "");
  if (src.get("allowTalkover") !== null) fd.set("allowTalkover", "on");
  // A blank number field parses as 0 downstream, not as the default, so a step
  // switched to a break without the count inputs on screen gets the house 2 x 30s.
  fd.set("avails", str(src, "avails") || "2");
  fd.set("unitSeconds", str(src, "unitSeconds") || "30");
  fd.set("hardTimeMinute", str(src, "hardTimeMinute"));
  return fd;
}

export async function saveStepAction(prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  try {
    await requireWrite("programming");
  } catch (e) {
    if (isFrameworkError(e)) throw e;
    return { error: message(e) };
  }
  if (!str(fd, "id")) return { error: "No step." };
  const decoded = decodeWhat(str(fd, "what"));
  if (!decoded) return { error: "Pick what this step plays." };

  const out = await updatePositionAction(prev, positionForm(fd, decoded, "id"));
  if (!out.error) revalidatePath("/admin/schedule/sounds/[id]", "page");
  return out;
}

export async function addStepAction(prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  try {
    await requireWrite("programming");
  } catch (e) {
    if (isFrameworkError(e)) throw e;
    return { error: message(e) };
  }
  if (!str(fd, "clockId")) return { error: "No sound." };
  const decoded = decodeWhat(str(fd, "what"));
  if (!decoded) return { error: "Pick what the new step plays." };

  const out = await addPositionAction(prev, positionForm(fd, decoded, "clockId"));
  if (!out.error) revalidatePath("/admin/schedule/sounds/[id]", "page");
  return out;
}
