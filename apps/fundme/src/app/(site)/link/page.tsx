import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getActiveVerification } from "@/lib/verification";
import { env } from "@/lib/env";
import { Heading, Money, Panel, Inset, Badge } from "@/components/mc-ui";
import { Countdown } from "@/components/countdown";
import { StartLinkForm, CancelLinkForm, ReuseLinkForm } from "@/components/forms/link-forms";
import { resolveCanonicalLink } from "@/lib/gnomepay-client";

export default async function LinkPage() {
  const user = await requireUser();
  const link = await prisma.minecraftLink.findUnique({ where: { userId: user.id } });

  if (link && link.status === "ACTIVE") {
    return (
      <div className="max-w-xl mx-auto space-y-4">
        <Heading>Minecraft linked</Heading>
        <Panel className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="mc-label">Player</span>
            <span className="pixel text-emerald">{link.playerName}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="mc-label">UUID</span>
            <span className="text-xs text-muted break-all">{link.uuid}</span>
          </div>
          <Badge tone="good">Verified</Badge>
        </Panel>
        <p className="text-sm text-muted">
          You&apos;re all set. Deposits from this Minecraft account are credited automatically. Head to your{" "}
          <a href="/wallet" className="text-emerald">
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

  const challenge = await getActiveVerification(user.id);

  return (
    <div className="max-w-xl mx-auto space-y-5">
      <Heading>Link your Minecraft account</Heading>

      {reusable && (
        <Panel className="space-y-3">
          <Badge tone="good">Linked on another GnomeCorp site</Badge>
          <p className="text-sm">
            We recognise <span className="pixel text-emerald">{reusable.mcName}</span> from another
            GnomeCorp site. Reuse it here without paying the verification amount again.
          </p>
          <ReuseLinkForm playerName={reusable.mcName ?? "this account"} />
        </Panel>
      )}

      <p className="text-sm text-muted">
        To prove you own your Minecraft account, send an exact, one-time amount to{" "}
        <span className="text-emerald">{env.firmName()}</span> in-game. We&apos;ll detect the payment, read the
        sender, and link you automatically. <strong>The amount is credited to your balance</strong> as your
        first deposit.
      </p>

      {challenge ? (
        <Panel className="space-y-4">
          <div className="text-center">
            <div className="mc-label">Pay exactly</div>
            <div className="text-3xl my-1">
              <Money amount={challenge.amount} />
            </div>
            <div className="mc-label">
              to {challenge.firmName} (account #{challenge.firmAccountId})
            </div>
          </div>

          <Inset className="space-y-1 text-sm">
            <div className="mc-label">In-game command</div>
            <code className="block text-emerald break-all">
              /firm pay into {challenge.firmName} {challenge.amount}
            </code>
            <p className="text-xs text-muted">
              Send this exact amount to {challenge.firmName}.
            </p>
          </Inset>

          <div className="flex items-center justify-between">
            <span className="text-sm text-muted">
              Expires in <Countdown expiresAt={challenge.expiresAt.toISOString()} />
            </span>
            <CancelLinkForm />
          </div>
          <p className="text-xs text-muted">
            This page checks for your payment automatically. Keep it open after you pay.
          </p>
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
