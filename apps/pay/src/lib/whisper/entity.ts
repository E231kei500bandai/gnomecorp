import "@/lib/server-guard";
import { INTERNAL_NAMES } from "./classify";

/**
 * Who a counterparty actually is.
 *
 * The Treasury feed puts a memo fragment in the counterparty column whenever the
 * transfer was not a plain player-to-player send. On prod that is 124 of 1,143
 * distinct names, and the damage is not cosmetic:
 *
 *   - every `GnomeFundMe withdrawal <cuid>` is a DIFFERENT counterparty, because the
 *     cuid is a payout id. 50-odd rows that are all the same firm rank as 50-odd
 *     separate parties, and a distinct-counterparty count over them is meaningless.
 *   - `Business payment: GnomeWhisperer -> GnomeFundMe` names two parties and neither
 *     of them is the string.
 *
 * The grammar below reduces each shape to the party it is really about. It is
 * deliberately anchored and deliberately small: four shapes, each one seen in prod,
 * with everything else falling through as a plain name rather than being guessed at.
 */

export type PartyKind = "PLAYER" | "FIRM" | "MEMO_ARTIFACT" | "UNRESOLVED";

export interface Party {
  /** Stable identity. Lower-cased, so a name that changes case across rows is one
   *  party and not two. */
  partyKey: string;
  /** What to show. The first form seen wins, so the reader sees the spelling the feed
   *  actually used. */
  display: string;
  kind: PartyKind;
  /** The estate entity this row is really about, when the memo names one. This is what
   *  makes 50 payout-id counterparties collapse into one firm. */
  entityKey: string | null;
  /** Which shape matched, so a party can be traced back to the rule that produced it
   *  rather than to a guess. */
  ruleKey: string;
}

const norm = (s: string) => s.trim().toLowerCase();

/** The governed estate list. A memo naming one of these is internal money, and the
 *  same const the classifier uses, so the two can never disagree about what is ours. */
const ESTATE = new Set(INTERNAL_NAMES.map(norm));
export const isEstateName = (s: string | null | undefined) => !!s && ESTATE.has(norm(s));

/**
 * Shape 1: `Business payment: <from> -> <to>`.
 *
 * Two parties, and the string is neither. The interesting one is the side that is NOT
 * the owner, because a payment from the owner to GnomeFundMe is a GnomeFundMe row.
 */
const BUSINESS_PAYMENT = /^business payment:\s*(.+?)\s*->\s*(.+?)\s*$/i;

/**
 * Shape 2: `<Firm> withdrawal <cuid>` and `<Firm> deposit <cuid>`.
 *
 * The trailing token is a payout id. Keeping it in the key is what turned one firm
 * into 50-odd distinct counterparties.
 */
const FIRM_MOVEMENT = /^(.+?)\s+(withdrawal|deposit|payout|refund)\s+([a-z0-9]{16,})\s*$/i;

/** Shape 3: `DemocracyBusiness import: <firm>`, and the other import forms. */
const IMPORT = /^[a-z]*\s*(?:business\s*)?import:\s*(.+?)\s*$/i;

/** Shape 4: a bare payout id with no name in front of it. There is no party to
 *  recover, so it resolves to nothing rather than to a fabricated one. */
const BARE_ID = /^[a-z0-9]{20,}$/i;

/**
 * Reduce a counterparty string to the party it is about.
 *
 * `self` is the estate name on our own side of the posting, so a two-sided memo can
 * pick the other party rather than naming us as our own counterparty.
 */
export function resolveParty(raw: string | null | undefined, self = "GnomeWhisperer"): Party | null {
  const value = raw?.trim();
  if (!value) return null;

  const bp = BUSINESS_PAYMENT.exec(value);
  if (bp) {
    const [, from, to] = bp;
    // The side that is not us. When both sides are estate entities, the destination is
    // the one the money is about.
    const other = norm(from) === norm(self) ? to : norm(to) === norm(self) ? from : to;
    return {
      partyKey: norm(other),
      display: other,
      kind: isEstateName(other) ? "FIRM" : "UNRESOLVED",
      entityKey: isEstateName(other) ? other : null,
      ruleKey: "memo_business_payment",
    };
  }

  const fm = FIRM_MOVEMENT.exec(value);
  if (fm) {
    const [, firm, verb] = fm;
    return {
      partyKey: norm(firm),
      display: firm,
      kind: isEstateName(firm) ? "FIRM" : "UNRESOLVED",
      entityKey: isEstateName(firm) ? firm : null,
      ruleKey: `memo_firm_${verb.toLowerCase()}`,
    };
  }

  const im = IMPORT.exec(value);
  if (im) {
    const [, firm] = im;
    return {
      partyKey: norm(firm),
      display: firm,
      kind: isEstateName(firm) ? "FIRM" : "UNRESOLVED",
      entityKey: isEstateName(firm) ? firm : null,
      ruleKey: "memo_import",
    };
  }

  if (BARE_ID.test(value)) {
    // A payout id with nothing around it. There is no party in this string, and
    // inventing one would be worse than saying so.
    return { partyKey: `artifact:${norm(value)}`, display: value, kind: "MEMO_ARTIFACT", entityKey: null, ruleKey: "memo_bare_id" };
  }

  // A plain name. Estate entities are known; everything else is a player or a firm we
  // have not resolved yet, and UNRESOLVED is the honest state until DCAPI says
  // otherwise.
  return {
    partyKey: norm(value),
    display: value,
    kind: isEstateName(value) ? "FIRM" : "UNRESOLVED",
    entityKey: isEstateName(value) ? value : null,
    ruleKey: "name",
  };
}

/**
 * Whether a posting is money that never left the estate.
 *
 * Both sides ours means the estate is no richer or poorer for it, so it must not
 * appear in revenue, spend or a counterparty ranking. This is materialised on the row
 * rather than recomputed per query, because every surface needs it and a surface that
 * forgets it double-counts.
 */
export function isEliminated(cls: string, counterparty: string | null, memo: string | null): boolean {
  if (cls === "INTERNAL") return true;
  const party = resolveParty(counterparty);
  if (party?.entityKey) return true;
  // A memo naming an estate entity on a transfer is the same event seen from the other
  // side. Anchored to the transfer classes so it cannot catch an ordinary trade memo
  // that happens to mention a site.
  if ((cls === "TRANSFER_IN" || cls === "TRANSFER_OUT") && memo) {
    for (const name of ESTATE) if (memo.toLowerCase().includes(name)) return true;
  }
  return false;
}

export { BUSINESS_PAYMENT, FIRM_MOVEMENT, IMPORT, BARE_ID };
