import { DcapiError } from "@gnomecorp/dcapi-client";

/**
 * The reserve-then-send OUTBOX send/reconcile/refund state machine, shared across
 * every estate money-out path (wallet withdrawal, firm payout, firm withdrawal,
 * creator payout). The reserve (USER/pool -> EXTERNAL) is model-specific and stays
 * in the app; THIS is the subtle, money-safety-critical part that was duplicated ~8
 * times and is worth exactly one audited copy:
 *
 *  - terminal states (SENT/FAILED) are never re-driven;
 *  - a transient Treasury failure (network/429/5xx) is AMBIGUOUS -> keep the reserve
 *    and retry with the same idempotency key; but past a grace window, resolve it
 *    against the Treasury ledger (settled -> SENT, confirmed-absent -> refund,
 *    unreadable -> stay reserved) rather than re-sending forever;
 *  - a deterministic rejection refunds immediately;
 *  - every state write is TERMINAL-SAFE (guarded so a slow/stale sender can never
 *    resurrect an already-resolved op, which is what caused a double refund).
 *
 * The engine owns the control flow; the app supplies an OutboxSpec binding it to a
 * concrete model + Treasury call + ledger scan + refund + audit/notify hooks. The
 * package never imports @/generated/prisma.
 */

export interface OutboxResult {
  id: string;
  status: string;
  amount: string;
  error?: string;
}

/** Why a refund happened, so the app can word its notification. */
export type FailKind = "rejected" | "unsettled";

export interface OutboxSpec<Rec> {
  /** The app's WithdrawalStatus values, injected so the engine stays enum-agnostic. */
  SENT: string;
  FAILED: string;
  NEEDS_RECONCILE: string;
  /** How long an ambiguous op may re-send before it is resolved against the ledger. */
  graceMs: number;

  load(id: string): Promise<Rec>;
  idOf(r: Rec): string;
  amountOf(r: Rec): string;
  statusOf(r: Rec): string;
  createdAtOf(r: Rec): Date;
  errorOf(r: Rec): string | undefined;

  /** True when payments are paused: never call the Treasury; leave the op reserved. */
  isPaused(): Promise<boolean>;

  /** Send via the Treasury; returns the txn id. Throws DcapiError on failure. */
  treasurySend(r: Rec): Promise<string>;
  /**
   * Scan the firm ledger for a SETTLED txn matching this record. Returns it, or null
   * if confirmed absent. THROWS if the ledger cannot be read (so we stay reserved
   * rather than refund on an unknown).
   */
  findSettled(r: Rec): Promise<{ txnId: string } | null>;

  /** Terminal-safe SENT write (guarded on non-terminal). Returns whether it applied. */
  markSent(id: string, txnId: string): Promise<boolean>;
  /** Terminal-safe NEEDS_RECONCILE write (guarded). Returns whether it applied. */
  markNeedsReconcile(id: string, error: string): Promise<boolean>;
  /** Row-locked, terminal-safe refund: reverse the reserve postings + mark FAILED + audit. */
  refund(id: string, reason: string): Promise<void>;

  /** Fired after a successful SENT (audit + notify). `viaReconcile` = resolved via the ledger scan. */
  onSent(r: Rec, txnId: string, viaReconcile: boolean): Promise<void>;
  /** Fired after a NEEDS_RECONCILE transition (audit). */
  onNeedsReconcile(r: Rec, err: DcapiError): Promise<void>;
  /** Fired after a refund landed the op in FAILED (notify). */
  onFailed(final: Rec, reason: string, kind: FailKind): Promise<void>;
}

export interface OutboxSender {
  /** Send (or re-send) a reserved op. Idempotent. */
  send(id: string): Promise<OutboxResult>;
  /** Re-attempt a batch of reserved-but-unsent ops (worker/admin). */
  retryStuck(ids: string[]): Promise<number>;
}

export function createOutboxSender<Rec>(spec: OutboxSpec<Rec>): OutboxSender {
  const result = (r: Rec, errorOverride?: string): OutboxResult => ({
    id: spec.idOf(r),
    status: spec.statusOf(r),
    amount: spec.amountOf(r),
    error: errorOverride ?? spec.errorOf(r),
  });

  async function send(id: string): Promise<OutboxResult> {
    const r = await spec.load(id);
    const st = spec.statusOf(r);
    if (st === spec.SENT) return result(r);
    if (st === spec.FAILED) return result(r);

    // Payments paused: never call the Treasury. Leave it reserved to retry on resume.
    if (await spec.isPaused()) return result(r, "Payments paused");

    try {
      const txnId = await spec.treasurySend(r);
      // Terminal-safe: only transition from a non-terminal state so a slow send can
      // never clobber a concurrent refund (which would resurrect settled money).
      if (!(await spec.markSent(id, txnId))) return result(await spec.load(id));
      await spec.onSent(r, txnId, false);
      return { id: spec.idOf(r), status: spec.SENT, amount: spec.amountOf(r) };
    } catch (err) {
      if (err instanceof DcapiError && err.isTransient) {
        // Ambiguous - the transfer may or may not have landed. A retry with the same
        // idempotency key is safe. But a transfer that keeps failing must not re-send
        // forever; past the grace window, resolve against the ledger.
        const ageMs = Date.now() - spec.createdAtOf(r).getTime();
        if (ageMs > spec.graceMs) {
          try {
            const settled = await spec.findSettled(r);
            if (settled) {
              if (!(await spec.markSent(id, settled.txnId))) return result(await spec.load(id));
              await spec.onSent(r, settled.txnId, true);
              return { id: spec.idOf(r), status: spec.SENT, amount: spec.amountOf(r) };
            }
            // Ledger read succeeded and the transfer is definitively absent: refund.
            const reason = `${err.code}: ${err.message} (unsettled after ${Math.round(ageMs / 60000)}m)`;
            await spec.refund(id, reason);
            const final = await spec.load(id);
            if (spec.statusOf(final) === spec.FAILED) await spec.onFailed(final, reason, "unsettled");
            return result(final);
          } catch {
            // Escalation failed (ledger unreadable, etc.) - fall through and stay
            // reserved for a later pass. Never refund on an unconfirmed absence.
          }
        }
        // Terminal-safe: never resurrect an already-resolved (SENT/FAILED) op.
        if (!(await spec.markNeedsReconcile(id, `${err.code}: ${err.message}`))) return result(await spec.load(id));
        await spec.onNeedsReconcile(r, err);
        return { id: spec.idOf(r), status: spec.NEEDS_RECONCILE, amount: spec.amountOf(r), error: err.message };
      }
      // Deterministic rejection (firm pool short, bad request, ...). Refund.
      const reason = err instanceof Error ? err.message : String(err);
      await spec.refund(id, reason);
      const final = await spec.load(id);
      if (spec.statusOf(final) === spec.FAILED) await spec.onFailed(final, reason, "rejected");
      return result(final);
    }
  }

  async function retryStuck(ids: string[]): Promise<number> {
    for (const id of ids) await send(id);
    return ids.length;
  }

  return { send, retryStuck };
}
