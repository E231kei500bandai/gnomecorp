import { describe, it, expect } from "vitest";
import { DcapiError } from "@gnomecorp/dcapi-client";
import { createOutboxSender, type OutboxSpec, type FailKind } from "./outbox";

const GRACE = 8 * 60 * 1000;
const S = { PENDING: "PENDING", SENT: "SENT", FAILED: "FAILED", NEEDS_RECONCILE: "NEEDS_RECONCILE" };

interface Rec {
  id: string;
  status: string;
  amount: string;
  createdAt: Date;
  error?: string;
}

interface Cfg {
  status?: string;
  ageMs?: number;
  paused?: boolean;
  send?: () => Promise<string>; // treasurySend behaviour
  findSettled?: () => Promise<{ txnId: string } | null>;
  /** mutate the record when treasurySend is called (simulate a concurrent refund) */
  onSendMutate?: (rec: Rec) => void;
}

function harness(cfg: Cfg = {}) {
  const rec: Rec = {
    id: "op1",
    status: cfg.status ?? S.PENDING,
    amount: "5.00",
    createdAt: new Date(Date.now() - (cfg.ageMs ?? 0)),
  };
  const calls = {
    treasurySend: 0,
    findSettled: 0,
    refund: 0,
    onSent: [] as Array<{ viaReconcile: boolean }>,
    onNeedsReconcile: 0,
    onFailed: [] as Array<{ kind: FailKind }>,
  };
  const nonTerminal = (s: string) => s === S.PENDING || s === S.NEEDS_RECONCILE;

  const spec: OutboxSpec<Rec> = {
    SENT: S.SENT,
    FAILED: S.FAILED,
    NEEDS_RECONCILE: S.NEEDS_RECONCILE,
    graceMs: GRACE,
    load: async () => ({ ...rec }),
    idOf: (r) => r.id,
    amountOf: (r) => r.amount,
    statusOf: (r) => r.status,
    createdAtOf: (r) => r.createdAt,
    errorOf: (r) => r.error,
    isPaused: async () => cfg.paused ?? false,
    treasurySend: async () => {
      calls.treasurySend++;
      cfg.onSendMutate?.(rec);
      return (cfg.send ?? (async () => "txn-99"))();
    },
    findSettled: async () => {
      calls.findSettled++;
      return (cfg.findSettled ?? (async () => null))();
    },
    markSent: async () => {
      if (!nonTerminal(rec.status)) return false;
      rec.status = S.SENT;
      rec.error = undefined;
      return true;
    },
    markNeedsReconcile: async (_id, error) => {
      if (!nonTerminal(rec.status)) return false;
      rec.status = S.NEEDS_RECONCILE;
      rec.error = error;
      return true;
    },
    refund: async (_id, reason) => {
      calls.refund++;
      if (rec.status === S.SENT || rec.status === S.FAILED) return;
      rec.status = S.FAILED;
      rec.error = reason;
    },
    onSent: async (_r, _txnId, viaReconcile) => {
      calls.onSent.push({ viaReconcile });
    },
    onNeedsReconcile: async () => {
      calls.onNeedsReconcile++;
    },
    onFailed: async (_final, _reason, kind) => {
      calls.onFailed.push({ kind });
    },
  };

  return { sender: createOutboxSender(spec), rec, calls };
}

const transient = () => Promise.reject(new DcapiError(503, "INTERNAL_ERROR", "boom"));
const deterministic = () => Promise.reject(new DcapiError(400, "BAD_REQUEST", "nope"));

describe("createOutboxSender.send", () => {
  it("no-ops on a terminal SENT op", async () => {
    const { sender, calls } = harness({ status: S.SENT });
    const r = await sender.send("op1");
    expect(r.status).toBe(S.SENT);
    expect(calls.treasurySend).toBe(0);
  });

  it("no-ops on a terminal FAILED op", async () => {
    const { sender, calls } = harness({ status: S.FAILED });
    const r = await sender.send("op1");
    expect(r.status).toBe(S.FAILED);
    expect(calls.treasurySend).toBe(0);
  });

  it("does not send while payments are paused", async () => {
    const { sender, calls } = harness({ paused: true });
    const r = await sender.send("op1");
    expect(r.error).toBe("Payments paused");
    expect(calls.treasurySend).toBe(0);
  });

  it("sends, marks SENT, fires onSent(viaReconcile=false)", async () => {
    const { sender, rec, calls } = harness({ send: async () => "txn-1" });
    const r = await sender.send("op1");
    expect(r.status).toBe(S.SENT);
    expect(rec.status).toBe(S.SENT);
    expect(calls.onSent).toEqual([{ viaReconcile: false }]);
  });

  it("does NOT resurrect a concurrently-refunded op (markSent guard fails)", async () => {
    // treasurySend 'succeeds' but the row was refunded (FAILED) in the meantime.
    const { sender, rec, calls } = harness({ onSendMutate: (x) => (x.status = S.FAILED) });
    const r = await sender.send("op1");
    expect(r.status).toBe(S.FAILED); // returns the current (refunded) state
    expect(rec.status).toBe(S.FAILED);
    expect(calls.onSent).toEqual([]); // no SENT side effects
  });

  it("transient within grace -> NEEDS_RECONCILE (no ledger scan, no refund)", async () => {
    const { sender, rec, calls } = harness({ ageMs: 60_000, send: transient });
    const r = await sender.send("op1");
    expect(r.status).toBe(S.NEEDS_RECONCILE);
    expect(r.error).toBe("boom");
    expect(rec.status).toBe(S.NEEDS_RECONCILE);
    expect(calls.findSettled).toBe(0);
    expect(calls.refund).toBe(0);
    expect(calls.onNeedsReconcile).toBe(1);
  });

  it("transient past grace + settled found -> SENT via reconcile", async () => {
    const { sender, rec, calls } = harness({
      ageMs: GRACE + 60_000,
      send: transient,
      findSettled: async () => ({ txnId: "txn-settled" }),
    });
    const r = await sender.send("op1");
    expect(r.status).toBe(S.SENT);
    expect(rec.status).toBe(S.SENT);
    expect(calls.onSent).toEqual([{ viaReconcile: true }]);
    expect(calls.refund).toBe(0);
  });

  it("transient past grace + confirmed absent -> refund + onFailed(unsettled)", async () => {
    const { sender, rec, calls } = harness({
      ageMs: GRACE + 60_000,
      send: transient,
      findSettled: async () => null,
    });
    const r = await sender.send("op1");
    expect(r.status).toBe(S.FAILED);
    expect(rec.status).toBe(S.FAILED);
    expect(calls.refund).toBe(1);
    expect(calls.onFailed).toEqual([{ kind: "unsettled" }]);
  });

  it("transient past grace + ledger UNREADABLE -> stays reserved (NEEDS_RECONCILE), never refunds", async () => {
    const { sender, rec, calls } = harness({
      ageMs: GRACE + 60_000,
      send: transient,
      findSettled: async () => {
        throw new DcapiError(0, "NETWORK_ERROR", "ledger down");
      },
    });
    const r = await sender.send("op1");
    expect(r.status).toBe(S.NEEDS_RECONCILE);
    expect(rec.status).toBe(S.NEEDS_RECONCILE);
    expect(calls.refund).toBe(0); // NEVER refund on an unconfirmed absence
    expect(calls.onNeedsReconcile).toBe(1);
  });

  it("deterministic rejection -> refund + onFailed(rejected)", async () => {
    const { sender, rec, calls } = harness({ send: deterministic });
    const r = await sender.send("op1");
    expect(r.status).toBe(S.FAILED);
    expect(rec.status).toBe(S.FAILED);
    expect(calls.refund).toBe(1);
    expect(calls.onFailed).toEqual([{ kind: "rejected" }]);
  });
});
