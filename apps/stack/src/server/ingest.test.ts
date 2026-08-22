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
        { id: OP, balance: "300.00" },
        { id: "pub1", balance: "100.00" }, // a PUBLICATION escrow account
      ],
      OP,
      EXT,
    );
    expect(sumPostings(ps).isZero()).toBe(true);
    expect(ps.find((p) => p.accountId === EXT)!.amount.toFixed(2)).toBe("100.00");
    expect(ps.find((p) => p.accountId === OP)!.amount.toFixed(2)).toBe("-75.00");
    expect(ps.find((p) => p.accountId === "pub1")!.amount.toFixed(2)).toBe("-25.00");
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
    const ps = buildTaxPostings(
      new Decimal("100.00"),
      [
        { id: "u1", balance: "10.00" },
        { id: "pub1", balance: "5.00" },
      ],
      OP,
      EXT,
    );
    expect(sumPostings(ps).isZero()).toBe(true);
    expect(ps.find((p) => p.accountId === "u1")!.amount.toFixed(2)).toBe("-10.00");
    expect(ps.find((p) => p.accountId === "pub1")!.amount.toFixed(2)).toBe("-5.00");
    const op = ps.find((p) => p.accountId === OP)!;
    expect(op.amount.toFixed(2)).toBe("-85.00");
    expect(op.allowNegative).toBe(true);
  });
});

describe("recordIdsInMemo (outflow match fallback when dcapiTxnId is not yet written back)", () => {
  const WITHDRAWAL = "cmrsvrobj001f1gofywfc4xwp";
  const PAYOUT = "cmrsww2a20012zk8gfi5l6u5r";

  it("pulls the record id out of every money-out memo the app sends", () => {
    expect(recordIdsInMemo(`GnomeStack withdrawal ${WITHDRAWAL}`)).toEqual([WITHDRAWAL]);
    expect(recordIdsInMemo(`GnomeStack payout ${PAYOUT}`)).toEqual([PAYOUT]);
    expect(recordIdsInMemo(`GnomeStack firm withdrawal ${WITHDRAWAL}`)).toEqual([WITHDRAWAL]);
    expect(recordIdsInMemo(`GnomeStack payout ${PAYOUT} [estate-settlement]`)).toEqual([PAYOUT]);
  });

  it("finds nothing in memos that carry no record id", () => {
    expect(recordIdsInMemo(null)).toEqual([]);
    expect(recordIdsInMemo("")).toEqual([]);
    expect(recordIdsInMemo("Corporate Balance Tax")).toEqual([]);
    expect(recordIdsInMemo("payment for the redstone contract")).toEqual([]);
  });
});
