import type { ReactNode } from "react";
import type { LegalDocContent } from "@/lib/legal-content";

/** Renders a structured legal document (Terms / Privacy) in the Gnomestack theme. */
export function LegalDoc({
  doc,
  effective,
  children,
}: {
  doc: LegalDocContent;
  effective: string;
  children?: ReactNode;
}) {
  return (
    <div className="max-w-2xl mx-auto px-4 py-10 space-y-6 text-sm leading-relaxed text-[var(--gf-text)]">
      <header className="space-y-1">
        <h1 className="gf-display text-3xl sm:text-4xl">{doc.title}</h1>
        <p className="text-[var(--gf-faint)] text-xs">Effective {effective} · Commonwealth of Redmont law</p>
      </header>
      <p className="text-[var(--gf-muted)]">{doc.intro}</p>
      {doc.sections.map((s, i) => (
        <section key={i} className="space-y-2">
          <h2 className="text-base font-bold text-[var(--gf-text)]">{s.heading}</h2>
          {s.blocks.map((b, j) =>
            "p" in b ? (
              <p key={j} className="text-[var(--gf-muted)]">
                {b.p}
              </p>
            ) : (
              <ul key={j} className="list-disc pl-5 space-y-1 text-[var(--gf-muted)]">
                {b.list.map((it, k) => (
                  <li key={k}>{it}</li>
                ))}
              </ul>
            ),
          )}
        </section>
      ))}
      {children}
    </div>
  );
}
