import Link from "next/link";

const STEPS = [
  { n: 1, title: "Link your Minecraft account", body: "Sign in with Discord and link your account so funds can pay out to you." },
  { n: 2, title: "Tell your story", body: "Write what you're raising for, add a cover image, and set an optional goal." },
  { n: 3, title: "Withdraw anytime", body: "Contributions land in your campaign escrow. Move them to your account whenever, fee-free." },
];

/** The creator track: turn a visitor into a campaign owner. */
export function HowItWorks() {
  return (
    <section className="gf-card p-6 sm:p-8 space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold">Raise for your own build or cause</h2>
          <p className="text-[var(--gf-muted)] mt-1">Start a campaign in minutes. Keep every coin you raise.</p>
        </div>
        <Link href="/start" className="gf-btn gf-btn-primary">Start a campaign</Link>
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
