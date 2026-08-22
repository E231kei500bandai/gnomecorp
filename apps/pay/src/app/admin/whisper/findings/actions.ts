"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { requireWrite } from "@/lib/auth";
import { audit } from "@/lib/audit";

/**
 * The only writer of the ack columns.
 *
 * The findings job never touches them, which is the single discipline that makes an
 * acknowledgement survive a re-run. Everything here is a deliberate human action and
 * is audited as one.
 */

const PATH = "/admin/whisper/findings";

/**
 * Acknowledge a finding by pinning its CURRENT evidence.
 *
 * Not by time. The finding comes back only when the evidence hash changes and the
 * change clears the detector's material threshold, so acknowledging a dormant position
 * silences it until the position actually moves rather than until a timer runs out.
 */
export async function ackFinding(formData: FormData) {
  const actor = await requireWrite("whisper");
  const key = String(formData.get("key") ?? "");
  const note = String(formData.get("note") ?? "").trim().slice(0, 500);
  if (!key) return;

  const finding = await prisma.whisperFinding.findUnique({ where: { key } });
  if (!finding) return;

  await prisma.whisperFinding.update({
    where: { key },
    data: {
      ackAt: new Date(),
      ackBy: actor.id,
      ackNote: note || null,
      // The hash as it stands right now. This is what a later run compares against.
      ackEvidenceHash: finding.evidenceHash,
      state: "BACKLOG",
    },
  });
  await audit(actor.id, "whisper.finding.ack", { key, kind: finding.kind, subject: finding.subjectKey, note });
  revalidatePath(PATH);
}

/** Put a finding down for a stated number of days. Deliberately separate from ack:
 *  a snooze says "not now", an acknowledgement says "this is fine until it changes",
 *  and collapsing them would make the second one expire. */
export async function snoozeFinding(formData: FormData) {
  const actor = await requireWrite("whisper");
  const key = String(formData.get("key") ?? "");
  const days = Math.min(90, Math.max(1, Number(formData.get("days") ?? 7) || 7));
  if (!key) return;

  await prisma.whisperFinding.update({
    where: { key },
    data: { snoozeUntil: new Date(Date.now() + days * 86_400_000) },
  });
  await audit(actor.id, "whisper.finding.snooze", { key, days });
  revalidatePath(PATH);
}

/** Undo an acknowledgement or a snooze. The job will re-evaluate on its next run. */
export async function reopenFinding(formData: FormData) {
  const actor = await requireWrite("whisper");
  const key = String(formData.get("key") ?? "");
  if (!key) return;

  await prisma.whisperFinding.update({
    where: { key },
    data: { ackAt: null, ackBy: null, ackNote: null, ackEvidenceHash: null, snoozeUntil: null, state: "OPEN" },
  });
  await audit(actor.id, "whisper.finding.reopen", { key });
  revalidatePath(PATH);
}
