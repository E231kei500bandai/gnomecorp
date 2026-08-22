import "@/lib/server-guard";
import { Prisma } from "@/generated/prisma/client";
import { LedgerTxnType } from "@/generated/prisma/enums";
import { Decimal, money, toMoneyString } from "@/lib/money";
import { feeSplit } from "@/lib/fees";
import { splitNet } from "@/lib/revenue-split";
import { xpForSpend } from "@/lib/xp";
import {
  SINGLETON,
  getPublicationAccountId,
  getPublicationMemberAccountId,
  getSingletonId,
  getUserAccountId,
  postTransaction,
  type Tx,
  type PostingInput,
} from "@/lib/ledger";

/**
 * Shared core for every paid action (subscribe, buy pass, unlock post) AND the
 * recurring-renewal worker. A purchase is an INTERNAL ledger move (no Treasury
 * call), so it's overdraft-guarded by the ledger and never has network ambiguity:
 *   reader USER wallet  -gross  →  PUBLICATION escrow +net  +  FEE +fee  (fee is currently 0, so net = gross).
 */

export type Interval = "MONTHLY" | "WEEKLY";

export interface ChargeArgs {
  userId: string;
  publicationId: string;
  gross: Decimal;
  txnType: LedgerTxnType; // SUBSCRIPTION | PASS | POST_UNLOCK
  memo: string;
  metadata?: Prisma.InputJsonValue;
}

export interface ChargeResult {
  ledgerTxnId: string;
  gross: Decimal;
  fee: Decimal;
  net: Decimal;
}

/**
 * Move `gross` from the reader's wallet into the publication, split per the
 * revenue shares: `USER −gross / FEE +fee / FOUNDER +residual / MEMBER_i +share_i`.
 * Σ(fee + residual + Σ shares) == gross, so the postings sum to zero. A publication
 * with no revenue-sharing members posts the whole net to the founder, exactly as
 * before. Zero-amount postings are dropped (USER + ≥1 credit always remain).
 */
export async function chargeWalletToPublication(tx: Tx, a: ChargeArgs): Promise<ChargeResult> {
  const { gross, fee, net } = feeSplit(a.gross);
  const userAcct = await getUserAccountId(a.userId, tx);
  const feeAcct = await getSingletonId(SINGLETON.FEE, tx);
  const founderAcct = await getPublicationAccountId(a.publicationId, tx);

  const members = await loadSplitMembers(tx, a);
  const { founderShare, memberShares } = splitNet(net, members);

  const postings: PostingInput[] = [{ accountId: userAcct, amount: gross.negated() }];
  if (fee.gt(0)) postings.push({ accountId: feeAcct, amount: fee });
  if (founderShare.gt(0)) postings.push({ accountId: founderAcct, amount: founderShare });
  for (const s of memberShares) {
    if (s.amount.gt(0)) {
      postings.push({ accountId: await getPublicationMemberAccountId(a.publicationId, s.userId, tx), amount: s.amount });
    }
  }

  const { ledgerTxnId } = await postTransaction({ type: a.txnType, memo: a.memo, metadata: a.metadata, postings }, tx);
  return { ledgerTxnId, gross, fee, net };
}

/**
 * Revenue-split recipients for a charge: ACTIVE members with pct > 0. For a
 * POST_UNLOCK whose post carries PostRevenueShare overrides, those rows REPLACE the
 * standing split for this one charge (the founder still takes the residual).
 */
async function loadSplitMembers(tx: Tx, a: ChargeArgs): Promise<{ userId: string; pct: Decimal }[]> {
  const postId = a.txnType === LedgerTxnType.POST_UNLOCK ? extractPostId(a.metadata) : null;
  if (postId) {
    const overrides = await tx.postRevenueShare.findMany({ where: { postId }, select: { userId: true, pct: true } });
    if (overrides.length > 0) return overrides.map((o) => ({ userId: o.userId, pct: money(o.pct.toString()) }));
  }
  const members = await tx.publicationMember.findMany({
    where: { publicationId: a.publicationId, status: "ACTIVE", revenueSharePct: { gt: 0 } },
    select: { userId: true, revenueSharePct: true },
  });
  return members.map((m) => ({ userId: m.userId, pct: money(m.revenueSharePct.toString()) }));
}

/** Pull a postId from charge metadata (unlockPostAction sets `metadata.postId`). */
function extractPostId(metadata: Prisma.InputJsonValue | undefined): string | null {
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    const v = (metadata as Record<string, unknown>).postId;
    if (typeof v === "string") return v;
  }
  return null;
}

export interface AwardChargeArgs {
  tipperId: string;
  publicationId: string;
  authorId: string; // the post author (the credit recipient)
  founderId: string; // the publication owner
  gross: Decimal;
  memo: string;
  metadata?: Prisma.InputJsonValue;
}

/**
 * Charge a reader's wallet for an award (tip) on a post and credit the post's
 * AUTHOR. Deliberately separate from chargeWalletToPublication so the shared
 * subscribe/pass/unlock split path is untouched: an award has exactly one credit
 * recipient (the author), never the publication's standing member split.
 *
 * Postings: `USER −gross / FEE +fee / AUTHOR +net`, which sum to zero (fee is 0
 * today, so the author nets the full gross). A founder's award lands in the
 * publication's base escrow (where their other revenue sits); a team author's
 * award lands in their member sub-account, which they withdraw via the existing
 * member payout path. The caller MUST have verified the author is the founder or
 * an active PublicationMember, otherwise the credited balance is unwithdrawable.
 */
export async function chargeAwardToAuthor(tx: Tx, a: AwardChargeArgs): Promise<ChargeResult> {
  const { gross, fee, net } = feeSplit(a.gross);
  const userAcct = await getUserAccountId(a.tipperId, tx);
  const feeAcct = await getSingletonId(SINGLETON.FEE, tx);
  const creditAcct =
    a.authorId === a.founderId
      ? await getPublicationAccountId(a.publicationId, tx)
      : await getPublicationMemberAccountId(a.publicationId, a.authorId, tx);

  const postings: PostingInput[] = [{ accountId: userAcct, amount: gross.negated() }];
  if (fee.gt(0)) postings.push({ accountId: feeAcct, amount: fee });
  postings.push({ accountId: creditAcct, amount: net });

  const { ledgerTxnId } = await postTransaction({ type: LedgerTxnType.AWARD, memo: a.memo, metadata: a.metadata, postings }, tx);
  return { ledgerTxnId, gross, fee, net };
}

/**
 * Award flat author/creator XP (publishing, engagement received, audience growth)
 * WITHOUT touching the spend-based leaderboard totals. Raises the level only.
 * No-op for non-positive amounts. Accepts the prisma client or a transaction.
 */
export async function awardXp(tx: Tx, userId: string, amount: number): Promise<void> {
  if (!Number.isFinite(amount) || amount <= 0) return;
  await tx.user.update({ where: { id: userId }, data: { xp: { increment: Math.round(amount) } } });
}

/** Award supporter XP + leaderboard totals for a purchase's net amount. Returns new XP total. */
export async function awardSpendXp(tx: Tx, userId: string, net: Decimal): Promise<number> {
  const xp = xpForSpend(toMoneyString(net));
  const u = await tx.user.update({
    where: { id: userId },
    data: {
      xp: { increment: xp },
      totalSupported: { increment: new Prisma.Decimal(toMoneyString(net)) },
      purchaseCount: { increment: 1 },
    },
    select: { xp: true },
  });
  return u.xp;
}

/** Add one billing interval to a date (calendar-correct month addition; +7 days for weekly). */
export function addInterval(from: Date, interval: Interval): Date {
  const d = new Date(from.getTime());
  if (interval === "WEEKLY") d.setDate(d.getDate() + 7);
  else d.setMonth(d.getMonth() + 1);
  return d;
}

/** Ensure a user follows a publication (idempotent), keeping followerCount accurate. */
export async function ensureFollow(tx: Tx, publicationId: string, userId: string): Promise<void> {
  const existing = await tx.follow.findUnique({
    where: { publicationId_userId: { publicationId, userId } },
    select: { id: true },
  });
  if (existing) return;
  await tx.follow.create({ data: { publicationId, userId } });
  await tx.publication.update({ where: { id: publicationId }, data: { followerCount: { increment: 1 } } });
}

/**
 * The prorated charge for an immediate mid-period upgrade: the price gap times the
 * unexpired fraction of the current period, rounded to cents. Zero when the gap or
 * the remaining time is non-positive (cheaper "upgrades" charge nothing now; the
 * new price simply applies from the next renewal).
 */
export function prorateUpgradeCharge(
  currentPrice: Decimal,
  newPrice: Decimal,
  periodStart: Date,
  periodEnd: Date,
  now: Date = new Date(),
): Decimal {
  const total = periodEnd.getTime() - periodStart.getTime();
  if (total <= 0) return money("0");
  const remaining = Math.min(Math.max(periodEnd.getTime() - now.getTime(), 0), total);
  const diff = newPrice.minus(currentPrice);
  if (remaining <= 0 || diff.lte(0)) return money("0");
  return money(diff.times(remaining / total).toFixed(2));
}

/** The price for a tier at the given interval, or null if that interval isn't offered. */
export function tierPrice(
  tier: { monthlyPrice: Prisma.Decimal | null; weeklyPrice: Prisma.Decimal | null },
  interval: Interval,
): Decimal | null {
  const raw = interval === "WEEKLY" ? tier.weeklyPrice : tier.monthlyPrice;
  return raw == null ? null : money(raw.toString());
}
