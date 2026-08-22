import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Decimal, money } from "@/lib/money";
import { fromDb } from "./money";

/** Get (or lazily create) the ad account for a canonical identity. */
export async function getOrCreateAdAccount(identityId: string) {
  return prisma.adAccount.upsert({
    where: { identityId },
    create: { identityId },
    update: {},
  });
}

/** Usable balance = ledger balance minus spend not yet flushed to the ledger. */
export function usableBalance(a: { balance: unknown; unflushedSpend: unknown }): Decimal {
  return fromDb(a.balance as string).minus(fromDb(a.unflushedSpend as string));
}

/**
 * A campaign's budget is escrowed (locked out of the advertiser's spendable
 * balance) for as long as it is in one of these states. DRAFT and REJECTED hold no
 * lock (still editable / not running); COMPLETED releases it (the run is over).
 * A PAUSED campaign KEEPS its lock: pausing is temporary; to free the funds the
 * advertiser closes the campaign.
 */
export const FUNDED_STATES = ["PENDING_REVIEW", "ACTIVE", "PAUSED"] as const;

export interface AccountFunding {
  balance: Decimal; // credited deposits minus flushed spend
  unflushedSpend: Decimal; // spend confirmed but not yet flushed to the ledger
  locked: Decimal; // sum of (totalBudget - spentTotal) over funded-state campaigns
  available: Decimal; // balance - unflushedSpend - locked; free to commit to a campaign
}

/**
 * The advertiser's funding breakdown. `available` is what a new campaign's budget
 * (or a budget increase) must not exceed: every funded campaign reserves its
 * unspent budget, so the account can always cover all of its running campaigns.
 * Pass `excludeCampaignId` when re-checking a campaign whose own budget is changing
 * (so its current lock isn't counted against the new budget).
 */
export async function getAccountFunding(
  accountId: string,
  excludeCampaignId?: string,
): Promise<AccountFunding> {
  const acct = await prisma.adAccount.findUniqueOrThrow({
    where: { id: accountId },
    select: { balance: true, unflushedSpend: true },
  });
  const funded = await prisma.campaign.findMany({
    where: {
      accountId,
      status: { in: [...FUNDED_STATES] },
      ...(excludeCampaignId ? { id: { not: excludeCampaignId } } : {}),
    },
    select: { totalBudget: true, spentTotal: true },
  });
  let locked = money(0);
  for (const c of funded) {
    const remaining = fromDb(c.totalBudget).minus(fromDb(c.spentTotal));
    if (remaining.gt(0)) locked = locked.plus(remaining);
  }
  const balance = fromDb(acct.balance);
  const unflushedSpend = fromDb(acct.unflushedSpend);
  return { balance, unflushedSpend, locked, available: balance.minus(unflushedSpend).minus(locked) };
}
