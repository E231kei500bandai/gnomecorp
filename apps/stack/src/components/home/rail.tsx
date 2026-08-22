import Link from "next/link";
import type { ReactNode } from "react";

/** A titled section + optional "See all" link + a responsive card grid. The
 *  caller passes the cards as children (PostCard or PublicationCard) and only
 *  renders the Rail when there's something to show. `cols` picks the density:
 *  4-up for the compact post cards, 3-up for publication cards. */
export function Rail({
  title,
  seeAllHref,
  cols = 3,
  children,
}: {
  title: string;
  seeAllHref?: string;
  cols?: 3 | 4;
  children: ReactNode;
}) {
  const grid = cols === 4 ? "grid gap-5 sm:grid-cols-2 lg:grid-cols-4" : "grid gap-5 sm:grid-cols-2 lg:grid-cols-3";
  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="gf-serif text-2xl font-bold">{title}</h2>
        {seeAllHref && (
          <Link href={seeAllHref} className="text-sm whitespace-nowrap text-[var(--gf-primary-dark)] hover:underline">
            See all →
          </Link>
        )}
      </div>
      <div className={grid}>{children}</div>
    </section>
  );
}
