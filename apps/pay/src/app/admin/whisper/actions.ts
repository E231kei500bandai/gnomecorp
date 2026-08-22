"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { requireWrite } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { currentWatermark } from "@/lib/whisper/desk";

/**
 * The Desk's writes.
 *
 * Every one is an explicit human action. In particular the watermark is advanced ONLY
 * here and never on a render: Link prefetches in production, so a prefetched page would
 * mark postings seen that the owner never opened, and the arrivals panel would be empty
 * when they actually arrived.
 */

const PATH = "/admin/whisper";

/** Advance the per-account high-water mark to now. Deliberately a button. */
export async function markSeen() {
  const actor = await requireWrite("whisper");
  const watermark = await currentWatermark();
  await prisma.whisperSeen.upsert({
    where: { scope: "global" },
    create: { scope: "global", watermark, seenAt: new Date(), seenBy: actor.id },
    update: { watermark, seenAt: new Date(), seenBy: actor.id },
  });
  await audit(actor.id, "whisper.desk.markSeen", { accounts: Object.keys(watermark).length });
  revalidatePath(PATH);
}

/** Save the current cut as a standing question, restorable to the exact URL. */
export async function saveView(formData: FormData) {
  const actor = await requireWrite("whisper");
  const name = String(formData.get("name") ?? "").trim().slice(0, 80);
  const path = String(formData.get("path") ?? "/admin/whisper/explore");
  const rawQuery = String(formData.get("query") ?? "");
  if (!name) return;

  // Stored as an object rather than a string so a later reader can rewrite one key
  // without reparsing, and so a saved view survives a parameter being renamed.
  const query = Object.fromEntries(new URLSearchParams(rawQuery).entries());
  await prisma.whisperView.create({ data: { name, path, query, pinned: true } });
  await audit(actor.id, "whisper.view.save", { name, path });
  revalidatePath(PATH);
}

export async function deleteView(formData: FormData) {
  const actor = await requireWrite("whisper");
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  await prisma.whisperView.delete({ where: { id } }).catch(() => undefined);
  await audit(actor.id, "whisper.view.delete", { id });
  revalidatePath(PATH);
}

/**
 * Save a group column's keys as a named set, usable later as a facet value.
 *
 * This is what makes the filter model an algebra: the counterparties that matched one
 * question become reusable under a different measure without anyone restating them.
 */
export async function saveSet(formData: FormData) {
  const actor = await requireWrite("whisper");
  const name = String(formData.get("name") ?? "").trim().slice(0, 60);
  const kind = String(formData.get("kind") ?? "counterparty");
  const keys = String(formData.get("keys") ?? "")
    .split("\n")
    .map((k) => k.trim())
    .filter(Boolean)
    .slice(0, 2000);
  if (!name || keys.length === 0) return;

  await prisma.whisperSet.upsert({
    where: { name },
    create: { name, kind, keys, createdFrom: { savedBy: actor.id } },
    update: { kind, keys },
  });
  await audit(actor.id, "whisper.set.save", { name, kind, size: keys.length });
  revalidatePath(PATH);
}

export async function deleteSet(formData: FormData) {
  const actor = await requireWrite("whisper");
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  await prisma.whisperSet.delete({ where: { id } }).catch(() => undefined);
  await audit(actor.id, "whisper.set.delete", { id });
  revalidatePath(PATH);
}
