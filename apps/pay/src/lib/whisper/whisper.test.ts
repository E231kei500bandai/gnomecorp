import { describe, it, expect } from "vitest";
import { classifyTxn } from "@/lib/whisper/classify";
import { detectRecurringSeries, type RecurringEvent } from "@/lib/whisper/detect";
import type { TransactionItem } from "@/lib/dcapi/types";

function item(over: Partial<TransactionItem>): TransactionItem {
  return {
    postingId: 1,
    txnId: 1,
    amount: "1.00",
    memo: null,
    message: null,
    settledAt: "2026-05-30T21:06:04Z",
    initiatorUuid: "c5b0ffff-ffff-fffe-ffff-fffffffffffe",
    pluginSystem: null,
    ...over,
  };
}

describe("classifyTxn", () => {
  it("credit ChestShop 'bought from' is a sale with the buyer as counterparty", () => {
    const c = classifyTxn(
      item({
        amount: "1.00",
        memo: "DanOg2018 bought x1 Cooked Cod from GnomeCorp Corporate Account",
        pluginSystem: "ChestShop",
      }),
    );
    expect(c.class).toBe("TRADE_SALE");
    expect(c.counterparty).toBe("DanOg2018");
    expect(c.itemName).toBe("Cooked Cod");
    expect(c.qty).toBe(1);
    expect(c.unitPrice).toBe("1");
    expect(c.counterpartyUuid).toBe("c5b0ffff-ffff-fffe-ffff-fffffffffffe");
  });

  it("debit ChestShop 'bought from' is a buy with the seller as counterparty", () => {
    const c = classifyTxn(
      item({
        amount: "-2880.00",
        memo: "GnomeWhisperer bought x64 Diamond Block from Vernicia",
        pluginSystem: "ChestShop",
      }),
    );
    expect(c.class).toBe("TRADE_BUY");
    expect(c.counterparty).toBe("Vernicia");
    expect(c.itemName).toBe("Diamond Block");
    expect(c.qty).toBe(64);
    expect(c.unitPrice).toBe("45");
    expect(c.counterpartyUuid).toBeNull();
  });

  it("handles the 'sold to' grammar on both sides", () => {
    const credit = classifyTxn(
      item({ amount: "10.00", memo: "GnomeWhisperer sold x5 Oak Log to Vernicia", pluginSystem: "ChestShop" }),
    );
    expect(credit.class).toBe("TRADE_SALE");
    expect(credit.counterparty).toBe("Vernicia");

    const debit = classifyTxn(
      item({ amount: "-10.00", memo: "Vernicia sold x5 Oak Log to GnomeWhisperer", pluginSystem: "ChestShop" }),
    );
    expect(debit.class).toBe("TRADE_BUY");
    expect(debit.counterparty).toBe("Vernicia");
  });

  it("classifies salaries by pluginSystem and keeps the memo as the series label", () => {
    const c = classifyTxn(item({ amount: "20.00", memo: "Government salary (designer)", pluginSystem: "treasury-salary" }));
    expect(c.class).toBe("SALARY");
    expect(c.counterparty).toBe("Government salary (designer)");
  });

  it("flags estate parties and settlement-tagged rows as INTERNAL", () => {
    const tagged = classifyTxn(item({ amount: "50.00", memo: "sweep [estate-settlement] x" }));
    expect(tagged.class).toBe("INTERNAL");

    const trade = classifyTxn(
      item({ amount: "5.00", memo: "Someone bought x1 Dirt from GnomeStack Reserve", pluginSystem: "ChestShop" }),
    );
    expect(trade.class).toBe("TRADE_SALE"); // buyer Someone is the counterparty, not us

    const internalTrade = classifyTxn(
      item({ amount: "-5.00", memo: "GnomeWhisperer bought x1 Dirt from GnomeStack Reserve", pluginSystem: "ChestShop" }),
    );
    expect(internalTrade.class).toBe("INTERNAL");
  });

  it("falls back to transfer classes by sign and OTHER on zero", () => {
    expect(classifyTxn(item({ amount: "9.00", memo: "hello" })).class).toBe("TRANSFER_IN");
    expect(classifyTxn(item({ amount: "-9.00", memo: "bye" })).class).toBe("TRANSFER_OUT");
    expect(classifyTxn(item({ amount: "0.00" })).class).toBe("OTHER");
  });

  it("estate-bound transfers are INTERNAL by word boundary, without prefix false positives", () => {
    const toSite = classifyTxn(item({ amount: "-90000.00", memo: "Business payment: GnomeWhisperer -> GnomeFundMe" }));
    expect(toSite.class).toBe("INTERNAL");
    const registry = classifyTxn(item({ amount: "-100.00", memo: "sent to Vernicia Holdings" }), ["Vernicia Holdings"]);
    expect(registry.class).toBe("INTERNAL"); // multi-word registry labels match as a bounded phrase
    const lookalike = classifyTxn(item({ amount: "9.00", memo: "gift from GnomePayer123" }));
    expect(lookalike.class).toBe("TRANSFER_IN");
  });

  it("classifies firm capital in/out and vault moves as CAPITAL, not revenue or spend", () => {
    const firmDraw = classifyTxn(item({ amount: "694206.90", memo: "Business withdrawal", pluginSystem: "BusinessPlugin" }));
    expect(firmDraw.class).toBe("CAPITAL"); // GnomeCorp -> owner, was a bogus Personal "revenue"
    const firmInject = classifyTxn(item({ amount: "-60000.00", memo: "Business deposit", pluginSystem: "BusinessPlugin" }));
    expect(firmInject.class).toBe("CAPITAL");
    const vaultIn = classifyTxn(item({ amount: "82000.00", memo: "Vault deposit (PostmanPat)", pluginSystem: "PostmanPat" }));
    expect(vaultIn.class).toBe("CAPITAL");
    const vaultOut = classifyTxn(item({ amount: "-40000.00", memo: "Vault withdraw (Essentials)", pluginSystem: "Essentials" }));
    expect(vaultOut.class).toBe("CAPITAL");
  });

  it("treats owner-firm draws (incl. GnomeStakes) and economy imports as non-P&L", () => {
    // GnomeStakes is an owner-run firm; a draw from it is internal, like a GnomeFundMe draw.
    const stakesDraw = classifyTxn(
      item({ amount: "1000000.00", memo: "GnomeStakes firm withdrawal cmq2cpcju0fpl15r0zcbzz413", pluginSystem: "rest-api" }),
    );
    expect(stakesDraw.class).toBe("INTERNAL");
    const stakesFund = classifyTxn(
      item({ amount: "-50000.00", memo: "Business payment: GnomeWhisperer -> GnomeStakes", pluginSystem: "BusinessPlugin" }),
    );
    expect(stakesFund.class).toBe("INTERNAL"); // funding the owner's own firm is not spend
    const opening = classifyTxn(
      item({ amount: "180733.73", memo: "EssentialsX import for GnomeWhisperer", pluginSystem: "TreasuryIngest" }),
    );
    expect(opening.class).toBe("CAPITAL"); // opening balance entering the treasury
  });

  it("keeps real firm payments and government payouts as operating transfers", () => {
    // "Business payment: A -> B" is a real firm outflow, not a capital draw.
    const firmPay = classifyTxn(
      item({ amount: "-34000.00", memo: "Business payment: GnomeWhisperer -> DCGovernment", pluginSystem: "BusinessPlugin" }),
    );
    expect(firmPay.class).toBe("TRANSFER_OUT");
    const govPayout = classifyTxn(
      item({ amount: "59500.00", memo: "Gov payout: r007 auction proceeds", pluginSystem: "Treasury-Core" }),
    );
    expect(govPayout.class).toBe("TRANSFER_IN");
    // A "Business withdrawal" memo without the business plugin is not a firm draw.
    const notFirm = classifyTxn(item({ amount: "9.00", memo: "Business withdrawal reimbursement", pluginSystem: null }));
    expect(notFirm.class).toBe("TRANSFER_IN");
  });
});

describe("detectRecurringSeries", () => {
  const ev = (day: string, amountAbs: string): RecurringEvent => ({
    accountLabel: "Personal",
    seriesKey: "Government salary (designer)",
    direction: "IN",
    amountAbs,
    settledAt: new Date(`${day}T12:00:00Z`),
  });

  it("finds a weekly salary and predicts the next payment", () => {
    const events = ["2026-06-02", "2026-06-09", "2026-06-16", "2026-06-23", "2026-06-30"].map((d) => ev(d, "20.00"));
    const out = detectRecurringSeries(events, new Date("2026-07-02T00:00:00Z"));
    expect(out).toHaveLength(1);
    expect(out[0].periodDays).toBe(7);
    expect(out[0].medianAmount).toBe("20.00");
    expect(out[0].status).toBe("ACTIVE");
    expect(out[0].nextExpected.toISOString().slice(0, 10)).toBe("2026-07-07");
  });

  it("marks an overdue series MISSED and a long-dead one ENDED", () => {
    const events = ["2026-05-05", "2026-05-12", "2026-05-19", "2026-05-26"].map((d) => ev(d, "20.00"));
    const missed = detectRecurringSeries(events, new Date("2026-06-10T00:00:00Z"));
    expect(missed[0].status).toBe("MISSED");
    const ended = detectRecurringSeries(events, new Date("2026-07-08T00:00:00Z"));
    expect(ended[0].status).toBe("ENDED");
  });

  it("rejects irregular gaps and too-few occurrences", () => {
    const irregular = ["2026-06-01", "2026-06-03", "2026-06-20", "2026-06-21"].map((d) => ev(d, "20.00"));
    expect(detectRecurringSeries(irregular, new Date("2026-07-01T00:00:00Z"))).toHaveLength(0);
    const few = ["2026-06-01", "2026-06-08"].map((d) => ev(d, "20.00"));
    expect(detectRecurringSeries(few, new Date("2026-07-01T00:00:00Z"))).toHaveLength(0);
  });

  it("collapses same-day repeats into one event", () => {
    const events = [
      ev("2026-06-02", "10.00"),
      ev("2026-06-02", "10.00"),
      ev("2026-06-09", "20.00"),
      ev("2026-06-16", "20.00"),
      ev("2026-06-23", "20.00"),
    ];
    const out = detectRecurringSeries(events, new Date("2026-06-25T00:00:00Z"));
    expect(out).toHaveLength(1);
    expect(out[0].occurrences).toBe(4);
    expect(out[0].medianAmount).toBe("20.00");
  });
});

describe("tradeKind", () => {
  const chest = (amount: string, memo: string) => classifyTxn(item({ amount, memo, pluginSystem: "ChestShop" })).tradeKind;

  // Party B is the sign owner in both grammars, so the verb plus the amount sign says
  // which side of whose sign we were on. No list of our own names is involved.
  it("splits our own signs from trading at other people's shops", () => {
    expect(chest("1.00", "DanOg2018 bought x1 Cooked Cod from GnomeCorp Corporate Account")).toBe("SHOP_SALE");
    expect(chest("-2880.00", "Homalapishte sold x64 Lapis Block to GnomeCorp Corporate Account")).toBe("SHOP_INTAKE");
    expect(chest("-2880.00", "GnomeWhisperer bought x64 Diamond Block from Vernicia")).toBe("PROCUREMENT");
    expect(chest("426.00", "GnomeWhisperer sold x34 Redstone Block to MZCD Corporate Account")).toBe("LIQUIDATION");
  });

  it("is null on non-ChestShop rows and on ChestShop rows whose memo does not parse", () => {
    expect(classifyTxn(item({ amount: "20.00", memo: "Government salary (designer)", pluginSystem: "treasury-salary" })).tradeKind).toBeNull();
    expect(classifyTxn(item({ amount: "9.00", memo: "hello" })).tradeKind).toBeNull();
    // Still a trade by direction, but the side is unknowable, so it joins neither desk.
    const odd = classifyTxn(item({ amount: "5.00", memo: "something unexpected", pluginSystem: "ChestShop" }));
    expect(odd.class).toBe("TRADE_SALE");
    expect(odd.tradeKind).toBeNull();
  });

  it("leaves estate-internal sign trades out of both desks", () => {
    const internal = classifyTxn(
      item({ amount: "-5.00", memo: "GnomeWhisperer bought x1 Dirt from GnomeStack Reserve", pluginSystem: "ChestShop" }),
    );
    expect(internal.class).toBe("INTERNAL");
    expect(internal.tradeKind).toBeNull();
  });
});
