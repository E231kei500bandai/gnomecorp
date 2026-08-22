import "@/lib/server-guard";
import { prisma } from "@/lib/db";

/**
 * Append-only audit record. Actions are dot-namespaced ("radio.track.pull",
 * "radio.log.recompile", "radio.role.grant"); the actor is a user, "system", or
 * "service:<name>". Every studio mutation writes one.
 *
 * Failures here must never break the caller. An audit write that throws would turn
 * a successful pull into a 500 and leave the operator hammering the button on a
 * track that is already off air.
 */

export interface AuditActor {
  id?: string | null;
  name?: string | null;
}

/** A user object, a bare id, or null for an unattributed system action. */
export type AuditActorInput = AuditActor | string | null | undefined;

export type AuditDetail = Record<string, unknown> | unknown[] | string | number | boolean | null;

/** AuditLog.detail is a string column, so structured detail is serialized here.
 *  BigInt is in range because LogItem.seq and Spin.seq are BigInt and both show up
 *  in log and as-run audit detail; JSON.stringify throws on one without this. */
const MAX_DETAIL = 4000;

function serialize(detail: AuditDetail | undefined): string | null {
  if (detail === undefined || detail === null) return null;
  if (typeof detail === "string") return detail.slice(0, MAX_DETAIL);
  try {
    return JSON.stringify(detail, (_k, v) => (typeof v === "bigint" ? v.toString() : v))?.slice(0, MAX_DETAIL) ?? null;
  } catch {
    return String(detail).slice(0, MAX_DETAIL);
  }
}

function normalize(actor: AuditActorInput): { actorId: string | null; actorName: string | null } {
  if (!actor) return { actorId: null, actorName: null };
  if (typeof actor === "string") return { actorId: actor, actorName: null };
  return { actorId: actor.id ?? null, actorName: actor.name ?? null };
}

export async function audit(actor: AuditActorInput, action: string, detail?: AuditDetail): Promise<void> {
  const { actorId, actorName } = normalize(actor);
  try {
    await prisma.auditLog.create({ data: { actorId, actorName, action, detail: serialize(detail) } });
  } catch (err) {
    console.error("[audit] failed to write audit log", action, err);
  }
}
