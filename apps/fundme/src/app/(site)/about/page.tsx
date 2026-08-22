import Link from "next/link";
import type { ReactNode } from "react";

export const metadata = { title: "How it works · GnomeFundMe" };

export default function AboutPage() {
  return (
    <div className="max-w-2xl mx-auto px-4 py-10 space-y-8">
      <div>
        <h1 className="text-3xl font-extrabold">How GnomeFundMe works</h1>
        <p className="text-[var(--gf-muted)] mt-2">
          GnomeFundMe is a crowdfunding platform for DemocracyCraft, run by GnomeCorp. Raise and give in server
          currency, with a simple custodial wallet so contributions are instant.
        </p>
      </div>

      <Section title="For backers">
        <ol className="list-decimal pl-5 space-y-1 text-[var(--gf-text)]">
          <li>Sign in with Discord and link your Minecraft account.</li>
          <li>
            Add funds to your wallet by paying GnomeFundMe in-game. It&apos;s credited automatically, with no
            deposit fee.
          </li>
          <li>
            Contribute to any campaign from your wallet in one click. There is no platform fee, so the campaign keeps
            100% of your gift.
          </li>
        </ol>
      </Section>

      <Section title="For creators">
        <ol className="list-decimal pl-5 space-y-1 text-[var(--gf-text)]">
          <li>Link your Minecraft account, then start a campaign with a title, story and (optional) goal.</li>
          <li>Share your campaign link. Contributions land in your campaign&apos;s escrow as they come in.</li>
          <li>Withdraw raised funds to your Minecraft account any time. There are no payout fees.</li>
          <li>You can raise for yourself or on behalf of another player.</li>
        </ol>
      </Section>

      <Section title="Our fee">
        <p>
          There is <strong>no platform fee</strong>. Campaigns keep 100% of every contribution. Adding funds and
          withdrawing are free too.
        </p>
      </Section>

      <Section title="Safety">
        <p>
          Every balance is fully backed by real server currency held by GnomeFundMe and reconciled continuously.
          Funds move on a double-entry ledger, and campaigns can be reported and moderated. Only contribute to
          campaigns you trust. GnomeCorp isn&apos;t responsible for how creators use raised funds.
        </p>
      </Section>

      <div className="flex gap-3">
        <Link href="/start" className="gf-btn gf-btn-primary">
          Start a campaign
        </Link>
        <Link href="/" className="gf-btn">
          Explore campaigns
        </Link>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-xl font-bold">{title}</h2>
      <div className="text-sm text-[var(--gf-text)] leading-relaxed">{children}</div>
    </section>
  );
}
