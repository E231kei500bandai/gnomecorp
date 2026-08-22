import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getActiveVerification, strayPaymentCutoff } from "@/lib/verification";
import { env } from "@/lib/env";
import { isPaymentsPaused } from "@/lib/site-settings";
import { formatMoney, money } from "@/lib/money";
import { Heading, Money, Panel, Inset, Badge } from "@/components/ui";
import { Countdown } from "@/components/countdown";
import { StartLinkForm, CancelLinkForm, ReuseLinkForm } from "@/components/forms/link-forms";
import { resolveCanonicalLink } from "@/lib/gnomepay-client";

export const metadata = { title: "Link Minecraft" };

export default async function LinkPage() {
  const user = await requireUser();
  const link = await prisma.minecraftLink.findUnique({ where: { userId: user.id } });

  if (link && link.status === "ACTIVE") {
    return (
      <div className="max-w-xl mx-auto px-4 py-8 space-y-4">
        <Heading>Minecraft linked</Heading>
        <Panel className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="gf-label">Player</span>
            <span className="font-extrabold text-[var(--gf-primary-dark)]">{link.playerName}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="gf-label">UUID</span>
            <span className="text-xs text-[var(--gf-muted)] break-all">{link.uuid}</span>
          </div>
          <Badge tone="good">Verified</Badge>
        </Panel>
        <p className="text-sm text-[var(--gf-muted)]">
          Deposits from this Minecraft account are credited automatically - head to your{" "}
          <a href="/wallet" className="text-[var(--gf-primary-dark)]">
            wallet
          </a>
          .
        </p>
      </div>
    );
  }

  const me = await prisma.user.findUnique({ where: { id: user.id }, select: { discordId: true } });
  const canonical = me?.discordId ? await resolveCanonicalLink(me.discordId) : null;
  const reusable =
    canonical?.found && canonical.mcUuid && canonical.linkStatus === "ACTIVE" ? canonical : null;

  const [challenge, paymentsPaused] = await Promise.all([getActiveVerification(user.id), isPaymentsPaused()]);

  // A payment that arrived recently but didn't match any code parks as
  // UNATTRIBUTED. Surface it so the payer isn't staring at a silent countdown.
  const strayPayments = challenge
    ? await prisma.ledgerPosting.findMany({
        where: {
          account: { key: "UNATTRIBUTED" },
          txn: { createdAt: { gte: strayPaymentCutoff() } },
          amount: { gt: 0 },
        },
        orderBy: { txn: { createdAt: "desc" } },
        take: 3,
        select: { id: true, amount: true },
      })
    : [];

  return (
    <div className="max-w-xl mx-auto px-4 py-8 space-y-5">
      <Heading>Link your Minecraft account</Heading>

      {paymentsPaused && (
        <Panel className="space-y-1 border-l-4! border-l-[var(--gf-accent)]!">
          <Badge tone="gold">Payments paused</Badge>
          <p className="text-sm text-[var(--gf-muted)]">
            Deposits aren&apos;t being read right now, so a verification payment would sit unseen until payments
            resume. Wait for the banner to clear before paying.
          </p>
        </Panel>
      )}

      {reusable && (
        <Panel className="space-y-3">
          <Badge tone="good">Linked on another GnomeCorp site</Badge>
          <p className="text-sm">
            We recognise <span className="font-extrabold text-[var(--gf-primary-dark)]">{reusable.mcName}</span> from another
            GnomeCorp site. You can link it here without a verification payment.
          </p>
          <ReuseLinkForm playerName={reusable.mcName ?? "this account"} />
        </Panel>
      )}

      <p className="text-sm text-[var(--gf-muted)]">
        To prove you own your Minecraft account, send an exact, one-time amount to{" "}
        <span className="text-[var(--gf-primary-dark)]">{env.firmName()}</span> in-game. We&apos;ll detect the payment, read the
        sender, and link you automatically. <strong>The amount is credited to your balance</strong> as your
        first deposit.
      </p>

      {challenge ? (
        <Panel className="space-y-4">
          <div className="text-center">
            <div className="gf-label">Pay exactly</div>
            <div className="text-3xl my-1">
              <Money amount={challenge.amount} />
            </div>
            <div className="gf-label">
              to {challenge.firmName} (account #{challenge.firmAccountId})
            </div>
          </div>

          <Inset className="space-y-1 text-sm">
            <div className="gf-label">In-game command</div>
            <code className="block text-[var(--gf-primary-dark)] break-all">
              /firm pay into {challenge.firmName} {challenge.amount}
            </code>
            <p className="text-xs text-[var(--gf-muted)]">
              Send this exact amount to {challenge.firmName}.
            </p>
          </Inset>

          <div className="flex items-center justify-between">
            <span className="text-sm text-[var(--gf-muted)]">
              Expires in <Countdown expiresAt={challenge.expiresAt.toISOString()} />
            </span>
            <CancelLinkForm />
          </div>
          <p className="text-xs text-[var(--gf-muted)]">
            This page checks for your payment automatically. Keep it open after you pay.
          </p>
          {strayPayments.length > 0 && (
            <Inset className="space-y-1 text-xs">
              <p className="text-[var(--gf-muted)]">
                {strayPayments.map((s) => `$${formatMoney(money(s.amount.toString()))}`).join(", ")} arrived recently
                without matching a code. A mistyped amount isn&apos;t lost: it parks safely, and once your link
                completes (or an admin attributes it) it credits to the payer&apos;s balance. Pay the exact amount
                above to finish linking.
              </p>
            </Inset>
          )}
        </Panel>
      ) : paymentsPaused ? (
        <Panel>
          <p className="text-sm text-[var(--gf-muted)]">Verification opens again when payments resume.</p>
        </Panel>
      ) : (
        <Panel className="space-y-3">
          <p className="text-sm">
            Generate a unique verification amount to begin. You&apos;ll have 30 minutes to send it.
          </p>
          <StartLinkForm />
        </Panel>
      )}
    </div>
  );
}
