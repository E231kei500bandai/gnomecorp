import Link from "next/link";
import { requireUser, safeInternalPath } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { isPostPubliclyVisible, isPublicationPubliclyServable } from "@/lib/moderation";
import { getUserBalance } from "@/lib/ledger";
import { getMyStats } from "@/lib/stats";
import { isPaymentsPaused } from "@/lib/site-settings";
import { env } from "@/lib/env";
import { formatMoney, money, toMoneyString } from "@/lib/money";
import { Heading, Money, Panel, Inset } from "@/components/ui";
import { PageShell } from "@/components/page-shell";
import { PageHeader } from "@/components/page-header";
import { Stat } from "@/components/stat";
import { PayoutStatusBadge } from "@/components/status-badge";
import { WithdrawForm } from "@/components/forms/withdraw-form";
import { FirmPayoutForm } from "@/components/forms/firm-payout-form";
import { TransferForm } from "@/components/forms/transfer-form";
import { LiveRefresh } from "@/components/live-refresh";
import { LocalDate } from "@/components/local-date";

export const metadata = { title: "Wallet" };

export default async function WalletPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; need?: string }>;
}) {
  const sp = await searchParams;
  const user = await requireUser();
  const [link, balance, account, stats, paymentsPaused] = await Promise.all([
    prisma.minecraftLink.findUnique({ where: { userId: user.id } }),
    getUserBalance(user.id),
    prisma.ledgerAccount.findUnique({ where: { userId: user.id }, select: { id: true } }),
    getMyStats(user.id),
    isPaymentsPaused(),
  ]);
  const linked = link?.status === "ACTIVE";

  const postings = account
    ? await prisma.ledgerPosting.findMany({
        where: { accountId: account.id },
        include: { txn: { select: { type: true, memo: true, createdAt: true } } },
        orderBy: { txn: { createdAt: "desc" } },
        take: 15,
      })
    : [];

  const [withdrawals, firmPayouts] = await Promise.all([
    prisma.withdrawal.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 5,
    }),
    prisma.firmPayout.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 5,
    }),
  ]);
  const canPayOut = balance.gt(0);

  // Deposit round-trip: a purchase form sent the buyer here with ?from= (and the
  // total they need). Once the live-refreshing balance covers it, the way back
  // lights up - without this, the buyer is stranded at the exact moment they
  // have money and intent.
  const fromPath = safeInternalPath(sp.from);
  const needRaw = sp.need && /^\d{1,9}(\.\d{1,2})?$/.test(sp.need) ? sp.need : null;
  const covered = needRaw != null && balance.gte(money(needRaw));
  const fromTitle = fromPath ? await resolveFromTitle(fromPath) : null;

  return (
    <PageShell width="reading" className="space-y-6">
      <LiveRefresh intervalMs={8000} />
      {fromPath && (
        <div
          className={`gf-inset flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm ${covered ? "ring-2 ring-[var(--gf-primary)]" : ""}`}
        >
          <span>
            {covered
              ? "Your balance now covers it."
              : needRaw
                ? `You need $${formatMoney(needRaw)} in total for that purchase.`
                : "Add funds, then head back to finish."}
          </span>
          <Link href={fromPath} className={covered ? "gf-btn gf-btn-primary" : "gf-link"}>
            Back to {fromTitle ?? "where you were"} →
          </Link>
        </div>
      )}
      <PageHeader
        title="Your wallet"
        action={
          <div className="text-right">
            <div className="gf-label">Balance</div>
            <div className="text-3xl">
              <Money amount={toMoneyString(balance)} />
            </div>
          </div>
        }
      />

      {!linked && (
        <Panel className="border-l-4! border-l-[var(--gf-accent)]!">
          <p className="text-sm">
            Link your Minecraft account to add and withdraw funds.{" "}
            <Link href="/link" className="gf-link">
              Link now →
            </Link>
          </p>
        </Panel>
      )}

      <div className="grid gap-6 md:grid-cols-2">
        <Panel className="space-y-3">
          <Heading as="h2">Add funds</Heading>
          {paymentsPaused ? (
            <p className="text-sm text-[var(--gf-muted)]">
              Deposits are paused right now. Hold off on paying in-game until they&apos;re back on - anything that does
              arrive will still be credited to your wallet.
            </p>
          ) : (
            <>
              <p className="text-sm text-[var(--gf-muted)]">
                Pay <span className="font-semibold text-[var(--gf-primary-dark)]">{env.firmName()}</span> in-game from
                your linked account and it&apos;s credited here automatically - no deposit fee.
              </p>
              <Inset>
                <div className="gf-label">In-game command</div>
                <code className="block text-[var(--gf-primary-dark)] break-all">
                  /firm pay into {env.firmName()} &lt;amount&gt;
                </code>
              </Inset>
              {linked && (
                <p className="text-xs text-[var(--gf-muted)]">
                  Linked as <span className="font-semibold">{link!.playerName}</span>. Deposits usually appear within a
                  few seconds.
                </p>
              )}
            </>
          )}
        </Panel>

        <Panel className="space-y-3">
          <Heading as="h2">Withdraw</Heading>
          <p className="text-sm text-[var(--gf-muted)]">
            Send unspent wallet funds back to your linked Minecraft account. No fees. Minimum 0.01.
            Anything you leave here is returned to your account automatically within about an hour,
            so the wallet is just a staging area for buying subscriptions, passes, and unlocks.
          </p>
          <WithdrawForm disabled={!linked || paymentsPaused} balance={toMoneyString(balance)} />
          {withdrawals.length > 0 && (
            <details className="border-t border-[var(--gf-border)] pt-2">
              <summary className="text-sm gf-link cursor-pointer select-none">Withdrawal history</summary>
              <ul className="divide-y divide-[var(--gf-border)] mt-1">
                {withdrawals.map((w) => (
                  <li key={w.id} className="flex items-center justify-between py-2 text-sm">
                    <span className="text-[var(--gf-muted)]">
                      <LocalDate iso={w.createdAt.toISOString()} format="datetime" />
                    </span>
                    <span className="flex items-center gap-3">
                      <Money amount={w.amount.toString()} />
                      <PayoutStatusBadge status={w.status} />
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Panel>
      </div>

      {/* One send surface: to a player, or to a firm. */}
      <Panel className="space-y-4">
        <Heading as="h2">Send money</Heading>
        <div className="grid gap-6 md:grid-cols-2">
          <div className="space-y-3">
            <h3 className="font-semibold">To a player</h3>
            <p className="text-sm text-[var(--gf-muted)]">
              Send part of your balance to another linked player by Minecraft name. Instant and free.
            </p>
            <TransferForm />
          </div>
          <div className="space-y-3 md:border-l md:border-[var(--gf-border)] md:pl-6">
            <h3 className="font-semibold">To a firm</h3>
            <p className="text-sm text-[var(--gf-muted)]">
              Pay any in-game firm from your wallet balance. We confirm a firm with that exact name exists
              before sending, but <span className="font-semibold">we cannot verify who controls it</span>.
              Firm payments are final - there are no reversals, refunds, or support once sent. No fees.
            </p>
            <FirmPayoutForm disabled={!canPayOut || paymentsPaused} />
            {firmPayouts.length > 0 && (
              <details>
                <summary className="text-sm gf-link cursor-pointer select-none">Firm payment history</summary>
                <ul className="divide-y divide-[var(--gf-border)] mt-1">
                  {firmPayouts.map((p) => (
                    <li key={p.id} className="flex items-center justify-between py-2 text-sm gap-3">
                      <span className="text-[var(--gf-muted)] min-w-0 truncate">
                        <LocalDate iso={p.createdAt.toISOString()} format="datetime" /> · {p.toFirm}
                      </span>
                      <span className="flex items-center gap-3 shrink-0">
                        <Money amount={p.amount.toString()} />
                        <PayoutStatusBadge status={p.status} />
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        </div>
      </Panel>

      <Panel className="space-y-3">
        <Heading as="h2">Your activity</Heading>
        <Inset className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
          <Stat label="Deposited" variant="bare">
            <Money amount={stats.deposited} />
          </Stat>
          <Stat label="Withdrawn" variant="bare">
            <Money amount={stats.withdrawn} />
          </Stat>
          <Stat label="Supported" variant="bare">
            <Money amount={stats.supported} />
          </Stat>
          <Stat label="Purchases" variant="bare">
            {stats.purchaseCount}
          </Stat>
        </Inset>
      </Panel>

      <Panel className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <Heading as="h2">Recent transactions</Heading>
          <Link href="/wallet/history" className="gf-link text-sm">
            All transactions →
          </Link>
        </div>
        {postings.length === 0 ? (
          <p className="text-sm text-[var(--gf-muted)]">No activity yet.</p>
        ) : (
          <ul className="divide-y divide-[var(--gf-border)]">
            {postings.map((p) => {
              const d = money(p.amount.toString());
              const neg = d.isNegative();
              return (
                <li key={p.id} className="flex items-center justify-between py-2 text-sm gap-3">
                  <span className="text-[var(--gf-muted)] min-w-0">
                    <span className="text-xs text-[var(--gf-faint)] tabular-nums mr-2">
                      <LocalDate iso={p.txn.createdAt.toISOString()} />
                    </span>
                    <span className="gf-badge mr-2">{txnLabel(p.txn.type, p.txn.memo)}</span>
                    <span className="truncate">{p.txn.memo}</span>
                  </span>
                  <span className={`tabular-nums font-semibold ${neg ? "text-[var(--gf-danger)]" : "text-[var(--gf-primary-dark)]"}`}>
                    {neg ? "-" : "+"}${formatMoney(d.abs())}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

    </PageShell>
  );
}

/** Display label for a ledger txn: transfers post as ADJUSTMENT under the hood. */
function txnLabel(type: string, memo: string | null): string {
  return memo?.startsWith("Transfer:") ? "TRANSFER" : type;
}

/** Best-effort title for the ?from= page (a post or publication), for the
 *  round-trip banner's "Back to ..." label. Mirrors the public pages' status
 *  gates so a crafted ?from= can't read unpublished or suspended titles. */
async function resolveFromTitle(fromPath: string): Promise<string | null> {
  const postMatch = /^\/p\/([^/?#]+)\/([^/?#]+)$/.exec(fromPath);
  if (postMatch) {
    const pub = await prisma.publication.findUnique({
      where: { slug: postMatch[1] },
      select: { id: true, status: true, owner: { select: { moderation: true } } },
    });
    if (!pub) return null;
    const post = await prisma.post.findUnique({
      where: { publicationId_slug: { publicationId: pub.id, slug: postMatch[2] } },
      select: { title: true, status: true, moderation: true, author: { select: { moderation: true } } },
    });
    if (!post) return null;
    const visible = isPostPubliclyVisible({
      postStatus: post.status,
      postModeration: post.moderation,
      authorModeration: post.author.moderation,
      pubStatus: pub.status,
      ownerModeration: pub.owner.moderation,
    });
    return visible ? `"${post.title}"` : null;
  }
  const pubMatch = /^\/p\/([^/?#]+)$/.exec(fromPath);
  if (pubMatch) {
    const pub = await prisma.publication.findUnique({
      where: { slug: pubMatch[1] },
      select: { title: true, status: true, owner: { select: { moderation: true } } },
    });
    return pub && isPublicationPubliclyServable(pub.status, pub.owner.moderation) ? pub.title : null;
  }
  return null;
}
