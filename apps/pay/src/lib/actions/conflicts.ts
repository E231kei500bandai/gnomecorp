"use server";

import { revalidatePath } from "next/cache";
import { requireWrite } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { setConflictStatus } from "@/lib/conflicts";
import type { AdminActionState } from "@/components/admin/forms";
import type { ConflictStatus } from "@/generated/prisma/enums";

const ALLOWED: ConflictStatus[] = ["RESOLVED", "FLAGGED", "IGNORED"];
const DONE: Record<string, string> = {
  FLAGGED: "Flagged as a violation.",
  RESOLVED: "Resolved.",
  IGNORED: "Dismissed.",
};

/** Admin-only: review an identity conflict (flag as violation / resolve / dismiss). */
export async function reviewConflictAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const admin = await requireWrite("identity");
  const id = String(formData.get("id") ?? "").trim();
  const status = String(formData.get("status") ?? "") as ConflictStatus;
  const note = ((formData.get("note") as string | null) ?? "").trim() || null;

  if (!id) return { error: "Missing conflict id." };
  if (!ALLOWED.includes(status)) return { error: "Pick flag, resolve or dismiss." };

  const exists = await prisma.identityConflict.findUnique({ where: { id }, select: { id: true } });
  if (!exists) return { error: "Conflict not found." };

  await setConflictStatus(id, status, note, admin.id);
  revalidatePath("/admin/conflicts");
  return { message: DONE[status] };
}
