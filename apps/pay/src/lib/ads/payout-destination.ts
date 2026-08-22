import "@/lib/server-guard";
import { dcapi } from "@/lib/dcapi/client";

/**
 * Resolve + VERIFY a publisher payout destination to a stable numeric Treasury
 * account id before it is ever stored. This is the single verification rail the
 * estate pattern requires: a destination is never a trusted typed number.
 *
 *  - PLAYER (self):  the owner's OWN proven-linked account, resolved from mcUuid.
 *  - PLAYER (named): an admin-typed player, resolved by name (override only).
 *  - FIRM:           resolved by name via the public-firm oracle; archived firms
 *                    and firms without a usable default account are rejected.
 *  - ACCOUNT:        a raw account id (admin override) existence-probed via its
 *                    public balance so a typo/dead id is caught at approval, not
 *                    at the first transfer.
 *
 * `label` is the human display name to store on Publisher.payoutRef (never load-
 * bearing; payoutAccountId is what money moves to).
 */

export type PayoutKind = "PLAYER" | "FIRM";
export interface ResolvedDestination {
  kind: PayoutKind;
  accountId: number;
  label: string;
}
export type ResolveResult = { ok: true; dest: ResolvedDestination } | { ok: false; error: string };

/** The owner's own linked player account, from their proven mcUuid. */
export async function resolvePlayerSelf(mcUuid: string): Promise<ResolveResult> {
  try {
    const { data } = await dcapi.getAccountByPlayer({ uuid: mcUuid });
    if (!Number.isInteger(data.accountId) || data.accountId <= 0) {
      return { ok: false, error: "Could not resolve a valid in-game account from the linked identity." };
    }
    return { ok: true, dest: { kind: "PLAYER", accountId: data.accountId, label: data.playerName } };
  } catch {
    return { ok: false, error: "Could not resolve the linked in-game account. Check the Minecraft link and try again." };
  }
}

/** An admin-typed player name -> their account (override path only). */
export async function resolvePlayerName(nameInput: string): Promise<ResolveResult> {
  const name = (nameInput ?? "").trim();
  if (!name) return { ok: false, error: "Enter a player name." };
  try {
    const { data } = await dcapi.getAccountByPlayer({ name });
    if (!Number.isInteger(data.accountId) || data.accountId <= 0) {
      return { ok: false, error: `Could not resolve a valid account for player "${name}".` };
    }
    return { ok: true, dest: { kind: "PLAYER", accountId: data.accountId, label: data.playerName } };
  } catch {
    return { ok: false, error: `Could not resolve player "${name}".` };
  }
}

/** A firm by exact name -> its default account. Rejects archived firms. */
export async function resolveFirm(firmNameInput: string): Promise<ResolveResult> {
  const firmName = (firmNameInput ?? "").trim();
  if (!firmName) return { ok: false, error: "Enter the exact firm name." };
  let data;
  try {
    ({ data } = await dcapi.getPublicFirm(firmName));
  } catch {
    return { ok: false, error: `No firm named "${firmName}" found. Check the exact spelling.` };
  }
  if (data.archived) {
    return { ok: false, error: `The firm "${data.displayName}" is archived and cannot receive payouts.` };
  }
  if (!Number.isInteger(data.defaultAccountId) || data.defaultAccountId <= 0) {
    return { ok: false, error: `The firm "${data.displayName}" has no usable payout account.` };
  }
  return { ok: true, dest: { kind: "FIRM", accountId: data.defaultAccountId, label: data.displayName } };
}

/** Existence-probe a raw account id (admin override) before trusting it. */
export async function probeAccount(accountId: number, kind: PayoutKind): Promise<ResolveResult> {
  if (!Number.isInteger(accountId) || accountId <= 0) return { ok: false, error: "Enter a valid account id." };
  try {
    await dcapi.getBalance(accountId);
  } catch {
    return { ok: false, error: `Account ${accountId} does not exist or could not be read.` };
  }
  return { ok: true, dest: { kind, accountId, label: `account ${accountId}` } };
}
