import Link from "next/link";
import { LocalDate } from "@/components/local-date";

/**
 * The SIMPLE post list row: a full-row link with title, a context line
 * (usually the publication), and a date on the right. Used by the library
 * lists and author profiles. The rich rows (inbox feed, publication archive)
 * carry covers, lock badges, and stats and stay their own components.
 */
export function PostRow({
  href,
  title,
  context,
  dateIso,
}: {
  href: string;
  title: string;
  context?: string;
  dateIso?: string | null;
}) {
  return (
    <Link href={href} className="flex items-center justify-between gap-3 p-3 hover:bg-[var(--gf-surface-2)] transition-colors">
      <div className="min-w-0">
        <span className="font-semibold truncate block">{title}</span>
        {context && <span className="text-xs text-[var(--gf-faint)] truncate">{context}</span>}
      </div>
      {dateIso && (
        <span className="text-xs text-[var(--gf-faint)] shrink-0">
          <LocalDate iso={dateIso} />
        </span>
      )}
    </Link>
  );
}
