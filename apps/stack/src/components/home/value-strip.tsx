import { Emoji } from "@/components/emoji";

const POINTS = [
  { icon: "✉️", title: "Free & paid subscriptions", body: "Follow for free, or subscribe to support a writer." },
  { icon: "💯", title: "Writers keep 100%", body: "No platform fee on subscriptions, passes, or unlocks." },
  { icon: "🪙", title: "On server currency", body: "Pay from your custodial wallet; cancel anytime." },
];

/** Value strip: the subscription model + keep-100% pitch, for readers and writers. */
export function ValueStrip() {
  return (
    <div className="grid sm:grid-cols-3 gap-3">
      {POINTS.map((p) => (
        <div key={p.title} className="gf-inset px-4 py-3 flex items-start gap-3">
          <span aria-hidden className="text-xl leading-none"><Emoji e={p.icon} /></span>
          <div>
            <div className="font-semibold text-sm">{p.title}</div>
            <div className="text-xs text-[var(--gf-muted)]">{p.body}</div>
          </div>
        </div>
      ))}
    </div>
  );
}
