import type { ReactNode } from "react";
import type { LegalDocContent } from "@/lib/legal-content";
import { PageShell } from "@/components/ui";

/**
 * Renders a structured legal document (Terms / Privacy) in the GnomePay theme.
 * Same shape as stack/fundme's legal-doc.tsx, mounted inside PageShell so the
 * page provides the main#main the skip link targets (pay's root layout does
 * not wrap children in <main>).
 */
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
    <PageShell width="reading">
      <div className="space-y-6 text-sm leading-relaxed text-[color:var(--gf-text)]">
        <header className="space-y-1">
          <h1 className="gf-display text-3xl">{doc.title}</h1>
          <p className="text-xs text-[color:var(--gf-faint)]">
            Effective {effective} · Commonwealth of Redmont law
          </p>
        </header>
        <p className="text-[color:var(--gf-muted)]">{doc.intro}</p>
        {doc.sections.map((s, i) => (
          <section key={i} className="space-y-2">
            <h2 className="text-base font-bold text-[color:var(--gf-text)]">{s.heading}</h2>
            {s.blocks.map((b, j) =>
              "p" in b ? (
                <p key={j} className="text-[color:var(--gf-muted)]">
                  {b.p}
                </p>
              ) : (
                <ul
                  key={j}
                  className="list-disc space-y-1 pl-5 text-[color:var(--gf-muted)]"
                >
                  {b.list.map((item, k) => (
                    <li key={k}>{item}</li>
                  ))}
                </ul>
              ),
            )}
          </section>
        ))}
        {children}
      </div>
    </PageShell>
  );
}
