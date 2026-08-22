import Link from "next/link";
import type { ReactNode } from "react";

export const metadata = { title: "How it works" };

export default function AboutPage() {
  return (
    <div className="max-w-2xl mx-auto px-4 py-10 space-y-8">
      <div>
        <h1 className="gf-display text-3xl sm:text-4xl">How Gnomestack works</h1>
        <p className="text-[var(--gf-muted)] mt-2">
          Gnomestack is a paid-newsletter platform for DemocracyCraft, run by GnomeCorp. Writers publish, and readers
          subscribe, follow, or unlock individual posts. It all runs on server currency, with a custodial wallet that
          makes purchases instant.
        </p>
      </div>

      <Section title="For readers">
        <ol className="list-decimal pl-5 space-y-1 text-[var(--gf-text)]">
          <li>Sign in with Discord and link your Minecraft account.</li>
          <li>Add funds to your wallet by paying Gnomestack in-game. It&apos;s credited automatically, with no fee.</li>
          <li>
            Follow any publication for free to get its posts in your inbox. To read paid posts, subscribe to a tier,
            buy a time-limited pass, or unlock just that post.
          </li>
        </ol>
      </Section>

      <Section title="For writers">
        <ol className="list-decimal pl-5 space-y-1 text-[var(--gf-text)]">
          <li>Link your Minecraft account, then start a publication with a name, description, and an about page.</li>
          <li>
            Write posts in Markdown and choose how each one is gated: free, paid (any subscriber/pass), or limited to
            a tier. Optionally let readers unlock a post à la carte.
          </li>
          <li>Set up subscription tiers and passes. Earnings land in your publication&apos;s escrow as they come in.</li>
          <li>Withdraw to your Minecraft account any time. There are no payout fees.</li>
        </ol>
      </Section>

      <Section title="Our fee">
        <p>
          There is <strong>no platform fee</strong>. Creators keep 100% of every subscription, pass, and post unlock.
          Adding funds and withdrawing are free too.
        </p>
      </Section>

      <Section title="Safety">
        <p>
          Every balance is fully backed by real server currency held by Gnomestack and reconciled continuously. Funds
          move on a double-entry ledger, and publications can be reported and moderated. Only subscribe to writers you
          trust. GnomeCorp isn&apos;t responsible for the content publishers produce.
        </p>
      </Section>

      <div className="flex gap-3">
        <Link href="/discover" className="gf-btn gf-btn-primary">
          Explore publications
        </Link>
        <Link href="/start" className="gf-btn">
          Start a publication
        </Link>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="gf-serif text-xl font-bold">{title}</h2>
      <div className="text-sm text-[var(--gf-text)] leading-relaxed">{children}</div>
    </section>
  );
}
