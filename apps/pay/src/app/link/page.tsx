import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getActiveChallenge } from "@/lib/link/challenge";
import { cancelLinkAction, pollLinkStatus, type LinkPollState } from "@/lib/actions/link";
import { PageShell, PageHeader, Card, Money, BackLink } from "@/components/ui";
import { LinkPoller } from "./link-poller";
import { StartLinkForm } from "./start-link-form";

export const metadata = { title: "Link your Minecraft account · GnomePay" };
export const dynamic = "force-dynamic";

/**
 * First-party Minecraft linking on GnomePay: prove the account by paying one exact,
 * unique micro-amount to GnomeBeacon in-game. The ad-deposit ingest matches it and
 * finalizes the canonical link, which then serves ad funding, payouts, and withdrawals.
 */
export default async function LinkPage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const user = await requireUser();
  const { from } = await searchParams;
  const row = await prisma.user.findUnique({ where: { id: user.id }, select: { discordId: true } });
  const discordId = row?.discordId ?? null;
  const identity = discordId
    ? await prisma.identity.findUnique({ where: { discordId }, select: { mcName: true, mcUuid: true, linkStatus: true } })
    : null;
  const linked = !!(identity?.mcUuid && identity.linkStatus === "ACTIVE");
  const challenge = !linked && discordId ? await getActiveChallenge(discordId) : null;
  const pollState: LinkPollState = !linked && discordId ? (await pollLinkStatus()).state : "waiting";
  const backHref = from === "publishers" ? "/publishers/new" : from === "ads" ? "/ads" : "/";

  return (
    <PageShell width="reading">
      {from && <BackLink href={backHref}>Back</BackLink>}

      {linked ? (
        <div className="flex flex-col gap-4">
          <PageHeader title="Your Minecraft account is linked" />
          <Card className="gf-inset text-sm">
            Linked as <span className="font-semibold text-[color:var(--gf-text)]">{identity?.mcName ?? "your account"}</span>.
            Ad funding, payouts, and withdrawals all use this account.
          </Card>
          <div className="flex gap-3">
            <Link href="/ads" className="gf-btn gf-btn-primary">
              Advertise
            </Link>
            <Link href="/publishers" className="gf-btn">
              Run ads on your site
            </Link>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <PageHeader title="Link your Minecraft account" />
          <p className="text-sm text-[color:var(--gf-muted)]">
            GnomePay matches money to your in-game account: ad funding you deposit, ad and publisher payouts, and
            withdrawals all reach you through it.
          </p>

          {challenge ? (
            <Card className="flex flex-col gap-3">
              <div>
                <div className="text-[10px] uppercase tracking-wide text-[color:var(--gf-muted)]">Pay exactly</div>
                <div className="text-3xl font-semibold">
                  <Money amount={challenge.amount} />
                </div>
              </div>
              <p className="text-sm">
                Pay this exact amount to <span className="font-semibold">{challenge.payAccountName}</span> in-game, from the
                Minecraft account you want to link:
              </p>
              <div className="gf-inset px-3 py-2">
                <div className="text-[10px] uppercase tracking-wide text-[color:var(--gf-muted)]">In-game command</div>
                <code className="text-sm text-[color:var(--gf-text)]">
                  /firm pay into {challenge.payAccountName} {challenge.amount}
                </code>
              </div>
              <p className="text-xs text-[color:var(--gf-muted)]">
                Whoever sends it is the account that gets linked. The amount becomes credit in your account, which you can
                spend on ads or withdraw.
              </p>
              <LinkPoller expiresAt={challenge.expiresAt.toISOString()} initialState={pollState} />
              <form action={cancelLinkAction}>
                <button className="gf-btn gf-btn-ghost gf-btn-sm">Cancel</button>
              </form>
            </Card>
          ) : (
            <Card className="flex flex-col items-start gap-3">
              {pollState === "conflict" && (
                <p className="text-xs text-[color:var(--gf-danger)]">
                  We received your payment, but that Minecraft account could not be linked because it conflicts with an
                  existing link. The payment is parked for an operator to review.
                </p>
              )}
              {pollState === "stray" && (
                <p className="text-xs text-[color:var(--gf-danger)]">
                  A payment arrived that matched no code. If that was you, it is parked and an operator can apply it.
                  You can start a new code.
                </p>
              )}
              <p className="text-sm text-[color:var(--gf-muted)]">
                Link by sending one small, exact payment to GnomeBeacon in-game. We give you the amount; whatever you send
                becomes credit in your account.
              </p>
              <StartLinkForm />
            </Card>
          )}

          <Card className="gf-inset text-xs text-[color:var(--gf-muted)]">
            Already linked on GnomeStack or GnomeFundMe? It syncs here on its own. Give it a few minutes and refresh.
          </Card>
        </div>
      )}
    </PageShell>
  );
}
