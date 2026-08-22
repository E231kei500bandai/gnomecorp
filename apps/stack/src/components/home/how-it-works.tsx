import Link from "next/link";

const STEPS = [
  { n: 1, title: "Link your Minecraft account", body: "Sign in with Discord and link your account so you can get paid." },
  { n: 2, title: "Write in Markdown", body: "Publish posts free, paid, or tier-gated, your choice per post." },
  { n: 3, title: "Turn on subscriptions", body: "Add tiers and passes, and keep 100% of what readers pay." },
];

/** The creator track: turn a reader into a writer. */
export function HowItWorks() {
  return (
    <section className="gf-card p-6 sm:p-8 space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="gf-serif text-2xl font-bold">Start your own publication</h2>
          <p className="text-[var(--gf-muted)] mt-1">Publish a newsletter on DemocracyCraft and keep everything you earn.</p>
        </div>
        <Link href="/start" className="gf-btn gf-btn-primary">Start a publication</Link>
      </div>
      <ol className="grid sm:grid-cols-3 gap-4">
        {STEPS.map((s) => (
          <li key={s.n} className="space-y-1">
            <div className="w-7 h-7 rounded-full bg-[var(--gf-primary)] text-white flex items-center justify-center font-bold text-sm">
              {s.n}
            </div>
            <div className="font-semibold text-sm">{s.title}</div>
            <div className="text-sm text-[var(--gf-muted)]">{s.body}</div>
          </li>
        ))}
      </ol>
    </section>
  );
}
