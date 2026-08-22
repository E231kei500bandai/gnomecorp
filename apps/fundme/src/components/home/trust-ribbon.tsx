const POINTS = [
  { icon: "💯", title: "Keep 100%", body: "No platform fee on any contribution." },
  { icon: "🏦", title: "Withdraw anytime", body: "Move raised funds to your Minecraft account whenever you want." },
  { icon: "📒", title: "Ledger-backed", body: "Every balance is held in a custodial double-entry ledger." },
];

/** Trust strip: the keep-100% / no-fee / custodial model is the platform's pitch,
 *  so it sits high on the page, not in the footer. */
export function TrustRibbon() {
  return (
    <div className="grid sm:grid-cols-3 gap-3">
      {POINTS.map((p) => (
        <div key={p.title} className="gf-inset px-4 py-3 flex items-start gap-3">
          <span aria-hidden className="text-xl leading-none">{p.icon}</span>
          <div>
            <div className="font-semibold text-sm">{p.title}</div>
            <div className="text-xs text-[var(--gf-muted)]">{p.body}</div>
          </div>
        </div>
      ))}
    </div>
  );
}
