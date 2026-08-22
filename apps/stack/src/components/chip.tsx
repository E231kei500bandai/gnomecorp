import Link from "next/link";

/** One pill in a filter/nav chip row (categories, sorts, boards, type filters). */
export function Chip({ active, href, label }: { active: boolean; href: string; label: string }) {
  return (
    <Link
      href={href}
      aria-current={active ? "true" : undefined}
      className={
        active
          ? "rounded-full border border-[var(--gf-primary)] bg-[var(--gf-primary)] px-3 py-1 text-sm font-medium text-white transition-colors"
          : "rounded-full border border-[var(--gf-border-2)] px-3 py-1 text-sm font-medium text-[var(--gf-muted)] transition-colors hover:border-[var(--gf-primary)] hover:text-[var(--gf-text)]"
      }
    >
      {label}
    </Link>
  );
}
