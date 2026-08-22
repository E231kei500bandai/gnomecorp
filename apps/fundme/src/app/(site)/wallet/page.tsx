import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getUserBalance } from "@/lib/ledger";
import { getMyStats } from "@/lib/stats";
import { isPaymentsPaused } from "@/lib/site-settings";
import { env } from "@/lib/env";
import { formatMoney, money, toMoneyString } from "@/lib/money";
import { Heading, Money, Panel, Inset, Badge } from "@/components/mc-ui";
import { WithdrawForm } from "@/components/forms/withdraw-form";
import { FirmPayoutForm } from "@/components/forms/firm-payout-form";
import { TransferForm } from "@/components/forms/transfer-form";
import { LiveRefresh } from "@/components/live-refresh";

export const metadata = { title: "Wallet · GnomeFundMe" };

export default async function WalletPage() {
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

  return (
    <div className="max-w-3xl mx-auto px-4 py-8 space-y-6">
      <LiveRefresh intervalMs={8000} />
      <div className="flex items-end justify-between flex-wrap gap-3">
        <Heading>Your wallet</Heading>
        <div className="text-right">
          <div className="gf-label">Balance</div>
          <div className="text-3xl">
            <Money amount={toMoneyString(balance)} />
          </div>
        </div>
      </div>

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
                your linked account and it&apos;s credited here automatically. There&apos;s no deposit fee.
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
            so the wallet is just a staging area for contributing.
          </p>
          <WithdrawForm disabled={!linked || paymentsPaused} balance={toMoneyString(balance)} />
        </Panel>
      </div>

      <Panel className="space-y-3">
        <Heading as="h2">Send to a player</Heading>
        <p className="text-sm text-[var(--gf-muted)]">
          Send part of your balance to another linked player by Minecraft name. Instant and free.
        </p>
        <TransferForm />
      </Panel>

      <Panel className="space-y-3 border-l-4! border-l-[var(--gf-accent)]!">
        <Heading as="h2">Pay a firm</Heading>
        <p className="text-sm text-[var(--gf-muted)]">
          Pay any in-game firm from your wallet balance. We confirm a firm with that exact name exists
          before sending, but <span className="font-semibold">we cannot verify who controls it</span>.
          Firm payments are final - there are no reversals, refunds, or support once sent. No fees.
        </p>
        <FirmPayoutForm disabled={!canPayOut || paymentsPaused} />
        {firmPayouts.length > 0 && (
          <ul className="divide-y divide-[var(--gf-border)] pt-1">
            {firmPayouts.map((p) => (
              <li key={p.id} className="flex items-center justify-between py-2 text-sm gap-3">
                <span className="text-[var(--gf-muted)] min-w-0 truncate">
                  {new Date(p.createdAt).toLocaleString()} · {p.toFirm}
                </span>
                <span className="flex items-center gap-3 shrink-0">
                  <Money amount={p.amount.toString()} />
                  <Badge tone={p.status === "SENT" ? "good" : p.status === "FAILED" ? "bad" : "gold"}>
                    {p.status}
                  </Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel className="space-y-3">
        <Heading as="h2">Your activity</Heading>
        <Inset className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
          <Stat k="Deposited">
            <Money amount={stats.deposited} />
          </Stat>
          <Stat k="Withdrawn">
            <Money amount={stats.withdrawn} />
          </Stat>
          <Stat k="Contributed">
            <Money amount={stats.contributed} />
          </Stat>
          <Stat k="Contributions">{stats.contributionsCount}</Stat>
          <Stat k="Campaigns">{stats.campaignsCreated}</Stat>
          <Stat k="Raised (net)">
            <Money amount={stats.raisedNet} />
          </Stat>
        </Inset>
      </Panel>

      <Panel className="space-y-3">
        <Heading as="h2">Recent transactions</Heading>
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
                    <span className="gf-badge mr-2">{p.txn.type}</span>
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

      {withdrawals.length > 0 && (
        <Panel className="space-y-3">
          <Heading as="h2">Withdrawals</Heading>
          <ul className="divide-y divide-[var(--gf-border)]">
            {withdrawals.map((w) => (
              <li key={w.id} className="flex items-center justify-between py-2 text-sm">
                <span className="text-[var(--gf-muted)]">{new Date(w.createdAt).toLocaleString()}</span>
                <span className="flex items-center gap-3">
                  <Money amount={w.amount.toString()} />
                  <Badge tone={w.status === "SENT" ? "good" : w.status === "FAILED" ? "bad" : "gold"}>
                    {w.status}
                  </Badge>
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}

function Stat({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="gf-label">{k}</div>
      <div className="mt-0.5 truncate">{children}</div>
    </div>
  );
}
