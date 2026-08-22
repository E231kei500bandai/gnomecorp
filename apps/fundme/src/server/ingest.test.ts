import { describe, it, expect } from "vitest";
import { buildTaxPostings, recordIdsInMemo } from "@/server/ingest";
import { Decimal } from "@/lib/money";

function sumPostings(ps: { amount: Decimal }[]): Decimal {
  return ps.reduce<Decimal>((a, p) => a.plus(p.amount), new Decimal(0));
}

const OP = "op-id";
const EXT = "ext-id";

describe("buildTaxPostings (balance-tax apportionment)", () => {
  it("debits held accounts pro-rata, credits EXTERNAL the whole tax, and sums to zero", () => {
    const ps = buildTaxPostings(
      new Decimal("100.00"),
      [
        { id: OP, balance: "300.00" }, // OPERATING is itself a held account
        { id: "u1", balance: "100.00" },
      ],
      OP,
      EXT,
    );
    expect(sumPostings(ps).isZero()).toBe(true);
    expect(ps.find((p) => p.accountId === EXT)!.amount.toFixed(2)).toBe("100.00");
    expect(ps.find((p) => p.accountId === OP)!.amount.toFixed(2)).toBe("-75.00");
    expect(ps.find((p) => p.accountId === "u1")!.amount.toFixed(2)).toBe("-25.00");
    // A held account's own share is a normal debit, not a deficit.
    expect(ps.find((p) => p.accountId === OP)!.allowNegative).toBeUndefined();
  });

  it("puts the whole tax on OPERATING (allowNegative) when nothing is held", () => {
    const ps = buildTaxPostings(new Decimal("40.00"), [], OP, EXT);
    expect(sumPostings(ps).isZero()).toBe(true);
    expect(ps).toHaveLength(2);
    const op = ps.find((p) => p.accountId === OP)!;
    expect(op.amount.toFixed(2)).toBe("-40.00");
    expect(op.allowNegative).toBe(true);
  });

  it("never debits a held account more than its balance; the remainder is an OPERATING deficit", () => {
    // Tax exceeds all held funds: each held share caps at its balance, the rest is a deficit.
    const ps = buildTaxPostings(
      new Decimal("100.00"),
      [
        { id: "u1", balance: "10.00" },
        { id: "u2", balance: "5.00" },
      ],
      OP,
      EXT,
    );
    expect(sumPostings(ps).isZero()).toBe(true);
    expect(ps.find((p) => p.accountId === "u1")!.amount.toFixed(2)).toBe("-10.00");
    expect(ps.find((p) => p.accountId === "u2")!.amount.toFixed(2)).toBe("-5.00");
    const op = ps.find((p) => p.accountId === OP)!;
    expect(op.amount.toFixed(2)).toBe("-85.00"); // 100 - 15 held
    expect(op.allowNegative).toBe(true);
  });

  it("keeps cents exact across many messy holders (sums to zero, no share over balance)", () => {
    const held = [
      { id: "a", balance: "1234.56" },
      { id: "b", balance: "9876.54" },
      { id: "c", balance: "0.77" },
      { id: "d", balance: "5000.00" },
      { id: "e", balance: "13.13" },
    ];
    const ps = buildTaxPostings(new Decimal("412.90"), held, OP, EXT);
    expect(sumPostings(ps).isZero()).toBe(true);
    const balById = new Map(held.map((h) => [h.id, new Decimal(h.balance)]));
    for (const p of ps) {
      if (p.accountId === EXT) continue;
      const bal = balById.get(p.accountId);
      if (bal) expect(p.amount.negated().lte(bal)).toBe(true);
    }
  });
});

describe("recordIdsInMemo (outflow match fallback when dcapiTxnId is not yet written back)", () => {
  const WITHDRAWAL = "cmrsvrobj001f1gofywfc4xwp";
  const PAYOUT = "cmrsww2a20012zk8gfi5l6u5r";

  it("pulls the record id out of every money-out memo the app sends", () => {
    expect(recordIdsInMemo(`GnomeFundMe withdrawal ${WITHDRAWAL}`)).toEqual([WITHDRAWAL]);
    expect(recordIdsInMemo(`GnomeFundMe payout ${PAYOUT}`)).toEqual([PAYOUT]);
    expect(recordIdsInMemo(`GnomeFundMe firm withdrawal ${WITHDRAWAL}`)).toEqual([WITHDRAWAL]);
    expect(recordIdsInMemo(`GnomeFundMe payout ${PAYOUT} [estate-settlement]`)).toEqual([PAYOUT]);
  });

  it("finds nothing in memos that carry no record id", () => {
    expect(recordIdsInMemo(null)).toEqual([]);
    expect(recordIdsInMemo("")).toEqual([]);
    expect(recordIdsInMemo("Corporate Balance Tax")).toEqual([]);
    expect(recordIdsInMemo("payment for the redstone contract")).toEqual([]);
  });
});
