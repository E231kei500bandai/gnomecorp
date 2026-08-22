import { describe, it, expect } from "vitest";
import { createLedgerEngine, LedgerError, InsufficientFundsError, type LedgerAdapter, type AccountUpdate } from "./ledger";

type Acct = { id: string; type: string; balance: string };

/** In-memory adapter so the pure posting ALGORITHM can be tested without a DB. */
function makeEngine(seed: Acct[], negativeAllowed: string[] = ["EXTERNAL"]) {
  const accounts = new Map(seed.map((a) => [a.id, { ...a }]));
  const locked: string[][] = [];
  const txns: Array<{ id: string; type: string }> = [];
  const postings: Array<{ txnId: string; accountId: string; amount: string; balanceAfter: string; createdAt: Date }> = [];
  const hookCalls: AccountUpdate[] = [];
  let seq = 0;
  const createdAt = new Date("2026-07-05T00:00:00.000Z");

  const adapter: LedgerAdapter<unknown, string, unknown> = {
    runInTransaction: (fn, existingTx) => fn(existingTx ?? { root: true }),
    lockAccounts: async (_tx, ids) => {
      locked.push([...ids]);
    },
    fetchAccounts: async (_tx, ids) => ids.filter((id) => accounts.has(id)).map((id) => ({ ...accounts.get(id)! })),
    createTxn: async (_tx, data) => {
      const id = `txn${++seq}`;
      txns.push({ id, type: data.type });
      return { id, createdAt };
    },
    updateBalance: async (_tx, id, balance) => {
      accounts.get(id)!.balance = balance;
    },
    createPostings: async (_tx, rows) => {
      postings.push(...rows);
    },
    afterAccountUpdate: async (_tx, u) => {
      hookCalls.push(u);
    },
  };

  const engine = createLedgerEngine<unknown, string, unknown>({ adapter, negativeAllowed: new Set(negativeAllowed) });
  return { engine, accounts, locked, txns, postings, hookCalls, createdAt };
}

describe("createLedgerEngine.postTransaction", () => {
  it("rejects fewer than two postings", async () => {
    const { engine } = makeEngine([{ id: "a", type: "USER", balance: "10.00" }]);
    await expect(engine.postTransaction({ type: "X", postings: [{ accountId: "a", amount: "0" }] })).rejects.toBeInstanceOf(LedgerError);
  });

  it("rejects postings that do not sum to zero", async () => {
    const { engine } = makeEngine([
      { id: "a", type: "USER", balance: "10.00" },
      { id: "b", type: "EXTERNAL", balance: "0.00" },
    ]);
    await expect(
      engine.postTransaction({ type: "X", postings: [{ accountId: "a", amount: "-5" }, { accountId: "b", amount: "4" }] }),
    ).rejects.toThrow(/do not balance/);
  });

  it("moves money, updates balances, and writes balanceAfter", async () => {
    const { engine, accounts, postings, txns } = makeEngine([
      { id: "user", type: "USER", balance: "10.00" },
      { id: "ext", type: "EXTERNAL", balance: "0.00" },
    ]);
    const r = await engine.postTransaction({
      type: "WITHDRAWAL",
      postings: [{ accountId: "user", amount: "-3" }, { accountId: "ext", amount: "3" }],
    });
    expect(r.ledgerTxnId).toBe("txn1");
    expect(accounts.get("user")!.balance).toBe("7.00");
    expect(accounts.get("ext")!.balance).toBe("3.00");
    expect(txns).toHaveLength(1);
    const up = postings.find((p) => p.accountId === "user")!;
    expect(up.amount).toBe("-3.00");
    expect(up.balanceAfter).toBe("7.00");
    expect(up.createdAt).toBeInstanceOf(Date);
  });

  it("locks the unique account ids in sorted order (deadlock-free)", async () => {
    const { engine, locked } = makeEngine([
      { id: "zeb", type: "USER", balance: "10.00" },
      { id: "apc", type: "EXTERNAL", balance: "0.00" },
    ]);
    await engine.postTransaction({ type: "X", postings: [{ accountId: "zeb", amount: "-1" }, { accountId: "apc", amount: "1" }] });
    expect(locked[0]).toEqual(["apc", "zeb"]);
  });

  it("guards a non-EXTERNAL account from going negative", async () => {
    const { engine } = makeEngine([
      { id: "user", type: "USER", balance: "2.00" },
      { id: "ext", type: "EXTERNAL", balance: "0.00" },
    ]);
    await expect(
      engine.postTransaction({ type: "X", postings: [{ accountId: "user", amount: "-5" }, { accountId: "ext", amount: "5" }] }),
    ).rejects.toBeInstanceOf(InsufficientFundsError);
  });

  it("exposes the overdrawn account on InsufficientFundsError (ingest quarantine gate)", async () => {
    const { engine } = makeEngine([
      { id: "op", type: "OPERATING", balance: "1.00" },
      { id: "ext", type: "EXTERNAL", balance: "0.00" },
    ]);
    let caught: unknown;
    try {
      await engine.postTransaction({ type: "X", postings: [{ accountId: "op", amount: "-5" }, { accountId: "ext", amount: "5" }] });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(InsufficientFundsError);
    const e = caught as InsufficientFundsError;
    expect(e.accountId).toBe("op");
    expect(e.accountType).toBe("OPERATING");
  });

  it("allows EXTERNAL to go negative (it mirrors the real economy)", async () => {
    const { engine, accounts } = makeEngine([
      { id: "user", type: "USER", balance: "0.00" },
      { id: "ext", type: "EXTERNAL", balance: "0.00" },
    ]);
    await engine.postTransaction({ type: "DEPOSIT", postings: [{ accountId: "ext", amount: "-5" }, { accountId: "user", amount: "5" }] });
    expect(accounts.get("ext")!.balance).toBe("-5.00");
    expect(accounts.get("user")!.balance).toBe("5.00");
  });

  it("aggregates multiple postings to the same account (balanceAfter is the net final)", async () => {
    const { engine, accounts, postings } = makeEngine([
      { id: "user", type: "USER", balance: "10.00" },
      { id: "ext", type: "EXTERNAL", balance: "0.00" },
    ]);
    await engine.postTransaction({
      type: "X",
      postings: [
        { accountId: "user", amount: "-3" },
        { accountId: "user", amount: "-2" },
        { accountId: "ext", amount: "5" },
      ],
    });
    expect(accounts.get("user")!.balance).toBe("5.00");
    const userPostings = postings.filter((p) => p.accountId === "user");
    expect(userPostings).toHaveLength(2);
    expect(userPostings.every((p) => p.balanceAfter === "5.00")).toBe(true);
  });

  it("throws when a posted account does not exist", async () => {
    const { engine } = makeEngine([{ id: "ext", type: "EXTERNAL", balance: "0.00" }]);
    await expect(
      engine.postTransaction({ type: "X", postings: [{ accountId: "ghost", amount: "-1" }, { accountId: "ext", amount: "1" }] }),
    ).rejects.toThrow(/not found/);
  });

  it("uses the existing transaction when one is provided", async () => {
    const { engine } = makeEngine([
      { id: "a", type: "USER", balance: "5.00" },
      { id: "ext", type: "EXTERNAL", balance: "0.00" },
    ]);
    const r = await engine.postTransaction(
      { type: "X", postings: [{ accountId: "a", amount: "-1" }, { accountId: "ext", amount: "1" }] },
      { my: "tx" },
    );
    expect(r.ledgerTxnId).toBe("txn1");
  });

  it("honors allowNegative: a flagged posting may drive its account negative (deficit)", async () => {
    const { engine, accounts } = makeEngine([
      { id: "op", type: "OPERATING", balance: "1.00" },
      { id: "ext", type: "EXTERNAL", balance: "0.00" },
    ]);
    // Without the flag this overdraws OPERATING and throws (see the guard test above).
    await engine.postTransaction({
      type: "TAX",
      postings: [
        { accountId: "op", amount: "-5", allowNegative: true },
        { accountId: "ext", amount: "5" },
      ],
    });
    expect(accounts.get("op")!.balance).toBe("-4.00");
    expect(accounts.get("ext")!.balance).toBe("5.00");
  });

  it("allowNegative on ONE posting exempts the whole account for the txn (flags OR per account)", async () => {
    const { engine, accounts } = makeEngine([
      { id: "op", type: "OPERATING", balance: "1.00" },
      { id: "ext", type: "EXTERNAL", balance: "0.00" },
    ]);
    await engine.postTransaction({
      type: "TAX",
      postings: [
        { accountId: "op", amount: "-2" }, // not flagged
        { accountId: "op", amount: "-4", allowNegative: true }, // flagged; net delta -6 on op
        { accountId: "ext", amount: "6" },
      ],
    });
    expect(accounts.get("op")!.balance).toBe("-5.00");
  });

  it("calls afterAccountUpdate for each touched account with pre/post balances and the txn instant", async () => {
    const { engine, hookCalls, createdAt } = makeEngine([
      { id: "user", type: "USER", balance: "10.00" },
      { id: "ext", type: "EXTERNAL", balance: "0.00" },
    ]);
    await engine.postTransaction({
      type: "WITHDRAWAL",
      postings: [{ accountId: "user", amount: "-3" }, { accountId: "ext", amount: "3" }],
    });
    expect(hookCalls).toHaveLength(2);
    const u = hookCalls.find((h) => h.accountId === "user")!;
    expect(u).toMatchObject({ type: "USER", oldBalance: "10.00", newBalance: "7.00" });
    expect(u.txnAt).toBe(createdAt);
    const e = hookCalls.find((h) => h.accountId === "ext")!;
    expect(e).toMatchObject({ type: "EXTERNAL", oldBalance: "0.00", newBalance: "3.00" });
  });

  it("works when the adapter omits afterAccountUpdate (the hook is optional)", async () => {
    const accounts = new Map([
      ["user", { id: "user", type: "USER", balance: "5.00" }],
      ["ext", { id: "ext", type: "EXTERNAL", balance: "0.00" }],
    ]);
    const adapter: LedgerAdapter<unknown, string, unknown> = {
      runInTransaction: (fn, existingTx) => fn(existingTx ?? {}),
      lockAccounts: async () => {},
      fetchAccounts: async (_tx, ids) => ids.filter((id) => accounts.has(id)).map((id) => ({ ...accounts.get(id)! })),
      createTxn: async () => ({ id: "txn1", createdAt: new Date() }),
      updateBalance: async (_tx, id, balance) => {
        accounts.get(id)!.balance = balance;
      },
      createPostings: async () => {},
      // no afterAccountUpdate
    };
    const engine = createLedgerEngine<unknown, string, unknown>({ adapter, negativeAllowed: new Set(["EXTERNAL"]) });
    await engine.postTransaction({ type: "X", postings: [{ accountId: "user", amount: "-1" }, { accountId: "ext", amount: "1" }] });
    expect(accounts.get("user")!.balance).toBe("4.00");
  });
});
