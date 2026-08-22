import { Decimal, money } from "@/lib/money";
import type { TransactionItem } from "@/lib/dcapi/types";

/**
 * Pure classification of a Treasury transaction feed item into a WhisperTxn
 * row. No IO here (unit-tested directly).
 *
 * ChestShop memo grammar (observed in the DCAPI corpus):
 *   "<A> bought x<qty> <item> from <B>"  - A paid B for goods
 *   "<A> sold x<qty> <item> to <B>"      - B paid A for goods
 * The row's signed amount says which side this account is on: credit means we
 * received money (sold goods), debit means we paid (bought goods). The verb
 * only determines which memo party is the counterparty.
 */

export type WhisperClass =
  | "TRADE_SALE"
  | "TRADE_BUY"
  | "SALARY"
  | "TRANSFER_IN"
  | "TRANSFER_OUT"
  | "INTERNAL"
  | "CAPITAL"
  | "OTHER";

/**
 * Which goods business a ChestShop posting belongs to. The sign owner is always
 * party B in both memo grammars, so the verb plus the amount sign identifies the
 * side without needing a list of our own names:
 *
 *   bought-from + credit -> SHOP_SALE    a customer bought at our sign
 *   sold-to     + debit  -> SHOP_INTAKE  our buy sign paid a player
 *   bought-from + debit  -> PROCUREMENT  we bought at someone else's shop
 *   sold-to     + credit -> LIQUIDATION  we sold into someone else's buy sign
 *
 * SHOP_* is the desk. PROCUREMENT/LIQUIDATION is off-desk, a separate business
 * that was previously summed into the same "margin" figure as the desk.
 */
export type TradeKind = "SHOP_SALE" | "SHOP_INTAKE" | "PROCUREMENT" | "LIQUIDATION";

/**
 * Refines `class` without churning it. Keeping class a stable 7-value set is what
 * lets the recurring detector and every read path keep working while tax, fines and
 * asset disposals stop being bucketed with ordinary trading.
 */
export type WhisperSubclass = "TAX" | "FINE" | "DISPOSAL" | "GOV_PAYOUT";

/**
 * Bumped whenever a rule below changes meaning. Every row is stamped with the
 * version that classified it, and the replay job picks up anything behind. A change
 * without a bump silently leaves the old rows on the old rule.
 */
export const CLASS_VERSION = 2;

export interface ClassifiedTxn {
  class: WhisperClass;
  subclass: WhisperSubclass | null;
  /** The named rule that fired, so a misclassification is attributable to a rule
   *  rather than to the file. */
  ruleKey: string;
  tradeKind: TradeKind | null; // ChestShop rows with a parsed memo only
  counterparty: string | null;
  counterpartyUuid: string | null;
  itemName: string | null;
  qty: number | null;
  unitPrice: string | null; // decimal string, 6dp
}

export const ESTATE_SETTLEMENT_TAG = "[estate-settlement]";

/** Owner-controlled entity names (the estate sites plus other firms the owner
 *  runs, e.g. the GnomeStakes gambling firm); a counterparty or memo naming one
 *  is internal money, not P&L. A "GnomeStakes firm withdrawal" is the owner
 *  drawing from their own firm, the same event as a GnomeFundMe withdrawal. */
export const INTERNAL_NAMES = ["GnomeCorp", "GnomeStack", "GnomeFundMe", "GnomePay", "GnomeBeacon", "GnomeStats", "GnomeStakes"];

/**
 * The governed list, and the only thing the sync and the replay may pass.
 *
 * It used to be INTERNAL_NAMES plus `registry.map(a => a.label)`, which fed the
 * WhisperAccount labels in as estate names. One of those labels is the word
 * "Personal", so the memo "Personal balance tax (0h 55m @ 1%/wk)" matched by word
 * boundary and 42 tax charges worth -1,516.06 were booked INTERNAL and silently
 * dropped from spend, profit and the counterparty table. Any future account label
 * that is a common English word would do the same thing.
 */
export const ESTATE_INTERNAL_NAMES: readonly string[] = INTERNAL_NAMES;

// Refinements that do not deserve their own class. Predicates are memo-shaped
// because that is where the Treasury states them; each is anchored so it cannot
// drift into an ordinary trade memo.
const TAX_RE = /\b(balance tax|property tax)\b/i;
const FINE_RE = /^fine:/i;
const DISPOSAL_RE = /^plot purchase:/i;
const GOV_PAYOUT_RE = /^gov payout:/i;

/** Named refinement for a transfer, or null when it is an ordinary one. */
function subclassOf(memo: string): { subclass: WhisperSubclass; ruleKey: string } | null {
  if (TAX_RE.test(memo)) return { subclass: "TAX", ruleKey: "memo_tax" };
  if (FINE_RE.test(memo)) return { subclass: "FINE", ruleKey: "memo_fine" };
  if (DISPOSAL_RE.test(memo)) return { subclass: "DISPOSAL", ruleKey: "memo_disposal" };
  if (GOV_PAYOUT_RE.test(memo)) return { subclass: "GOV_PAYOUT", ruleKey: "memo_gov_payout" };
  return null;
}

const BOUGHT_RE = /^(.+?) bought x(\d+) (.+?) from (.+)$/;
const SOLD_RE = /^(.+?) sold x(\d+) (.+?) to (.+)$/;

// Capital movements: the owner shuffling their own money, not income or spend.
// Firm capital in/out uses the business plugin's "Business withdrawal"/"Business
// deposit" memos (NOT "Business payment: A -> B", which is a real firm payment);
// cash <-> personal vault uses "Vault deposit"/"Vault withdraw" across the ATM
// plugins (Essentials, PostmanPat, BountyHunters, ...); an economy import is the
// opening balance entering the treasury. The migration that backfills existing
// rows mirrors these exact predicates.
const CAPITAL_FIRM_RE = /^business (withdrawal|deposit)/i;
const CAPITAL_VAULT_RE = /^vault (deposit|withdraw)/i;
const CAPITAL_IMPORT_RE = /\bimport\b/i;

function isCapitalMovement(plugin: string, memo: string): boolean {
  if (CAPITAL_VAULT_RE.test(memo)) return true;
  if (plugin === "businessplugin" && CAPITAL_FIRM_RE.test(memo)) return true;
  if (plugin === "treasuryingest" && CAPITAL_IMPORT_RE.test(memo)) return true;
  return false;
}

/** Word-boundary phrase match against the estate names, so "Business payment:
 *  X -> GnomeFundMe" and "GnomeCorp Corporate Account" hit while a player
 *  named GnomePayer123 does not. */
function normalizeWords(s: string): string {
  return s
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter(Boolean)
    .join(" ");
}

function isInternalName(text: string, extraInternal: readonly string[]): boolean {
  const hay = ` ${normalizeWords(text)} `;
  for (const internal of [...INTERNAL_NAMES, ...extraInternal]) {
    const needle = normalizeWords(internal);
    if (needle && hay.includes(` ${needle} `)) return true;
  }
  return false;
}

export function classifyTxn(item: TransactionItem, extraInternalNames: readonly string[] = []): ClassifiedTxn {
  const amount = money(item.amount);
  const credit = amount.gt(0);
  const memo = (item.memo ?? item.message ?? "").trim();
  const plugin = (item.pluginSystem ?? "").toLowerCase();

  const base: ClassifiedTxn = {
    class: "OTHER",
    subclass: null,
    ruleKey: "unmatched",
    tradeKind: null,
    counterparty: null,
    counterpartyUuid: credit ? item.initiatorUuid : null,
    itemName: null,
    qty: null,
    unitPrice: null,
  };

  if (amount.isZero()) return { ...base, ruleKey: "zero_amount" };

  // Estate-internal movement never counts as revenue or spend.
  if (memo.includes(ESTATE_SETTLEMENT_TAG)) return { ...base, class: "INTERNAL", ruleKey: "settlement_tag" };

  if (plugin === "chestshop") {
    const bought = BOUGHT_RE.exec(memo);
    const sold = bought ? null : SOLD_RE.exec(memo);
    const m = bought ?? sold;
    if (m) {
      const [, partyA, qtyRaw, itemName, partyB] = m;
      // The counterparty is whichever memo party is not us: the payer on a
      // credit, the payee on a debit. In "bought" the payer is A; in "sold"
      // the payer is B.
      const payer = bought ? partyA : partyB;
      const payee = bought ? partyB : partyA;
      const counterparty = (credit ? payer : payee).trim();
      const qty = Number.parseInt(qtyRaw, 10);
      const unitPrice =
        Number.isFinite(qty) && qty > 0 ? amount.abs().div(qty).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toString() : null;
      if (isInternalName(counterparty, extraInternalNames))
        return { ...base, class: "INTERNAL", ruleKey: "chestshop_estate_party", counterparty };
      // Party B is the sign owner in both grammars, so being credited on a
      // "bought from" (or debited on a "sold to") means the sign was ours.
      const ours = bought ? credit : !credit;
      return {
        class: credit ? "TRADE_SALE" : "TRADE_BUY",
        subclass: null,
        ruleKey: "chestshop_trade",
        tradeKind: ours ? (credit ? "SHOP_SALE" : "SHOP_INTAKE") : credit ? "LIQUIDATION" : "PROCUREMENT",
        counterparty,
        counterpartyUuid: credit ? item.initiatorUuid : null,
        itemName: itemName.trim(),
        qty: Number.isFinite(qty) ? qty : null,
        unitPrice,
      };
    }
    // ChestShop row with an unrecognized memo: still a trade by direction, but the
    // side is unknowable without the verb, so it stays out of both desk totals.
    return { ...base, class: credit ? "TRADE_SALE" : "TRADE_BUY", ruleKey: "chestshop_unparsed" };
  }

  if (plugin.includes("salary")) {
    // Series label comes from the memo ("Government salary (designer)").
    return { ...base, class: "SALARY", ruleKey: "salary_plugin", counterparty: memo || "Salary" };
  }

  // Capital is tested BEFORE the estate-name rule. The other order was an ordering
  // bug: an opening-balance import whose memo happens to name an estate firm
  // ("DemocracyBusiness import: GnomeCorp", +275,637.00) matched the name rule and
  // booked INTERNAL, while its sibling from the same day, same plugin
  // ("EssentialsX import for GnomeWhisperer") fell through to CAPITAL. Two identical
  // events, two classes.
  if (isCapitalMovement(plugin, memo)) return { ...base, class: "CAPITAL", ruleKey: "capital_move" };

  // Free-form transfer memos: keep the memo as context; flag estate parties.
  if (memo && isInternalName(memo, extraInternalNames))
    return { ...base, class: "INTERNAL", ruleKey: "memo_estate_name", counterparty: memo };

  // Tax, fines, asset disposals and government payouts are transfers, but they are
  // not trading. They keep their class and gain a subclass, so the read layer can
  // lift them out of operating revenue and spend without churning the class set.
  const refined = subclassOf(memo);
  if (refined) {
    return {
      ...base,
      class: credit ? "TRANSFER_IN" : "TRANSFER_OUT",
      subclass: refined.subclass,
      ruleKey: refined.ruleKey,
    };
  }

  return { ...base, class: credit ? "TRANSFER_IN" : "TRANSFER_OUT", ruleKey: "transfer_by_sign" };
}
