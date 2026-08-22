import Link from "next/link";
import { Emoji } from "@/components/emoji";

/**
 * Branded 404 for the public site (renders inside the site chrome). Dead links
 * shared in Discord are a primary entry path, so this page has to lead somewhere:
 * home, discovery, and the top publications.
 */
export default function NotFound() {
  return (
    <div className="max-w-xl mx-auto px-4 py-16 text-center space-y-6">
      <div className="text-6xl" aria-hidden>
        <Emoji e="🍄" />
      </div>
      <h1 className="gf-display text-3xl sm:text-4xl">This page doesn&apos;t exist</h1>
      <p className="text-[var(--gf-muted)]">
        The link may be wrong, or the post or publication was unpublished or taken down.
      </p>
      <div className="flex items-center justify-center gap-3 flex-wrap">
        <Link href="/" className="gf-btn gf-btn-primary">
          Browse publications
        </Link>
        <Link href="/leaderboard" className="gf-btn">
          Top publications
        </Link>
      </div>
    </div>
  );
}
