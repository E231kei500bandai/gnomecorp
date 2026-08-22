import Link from "next/link";
import { Emoji } from "@/components/emoji";

/**
 * Root 404: catches anything outside the (site) route group (the public site has
 * its own chrome-wrapped one). No layout chrome here, so it stands alone.
 */
export default function NotFound() {
  return (
    <main className="min-h-screen flex items-center justify-center px-4">
      <div className="max-w-md text-center space-y-5">
        <div className="text-6xl" aria-hidden>
          <Emoji e="🍄" />
        </div>
        <h1 className="gf-display text-3xl">This page doesn&apos;t exist</h1>
        <Link href="/" className="gf-btn gf-btn-primary inline-block">
          Back to Gnomestack
        </Link>
      </div>
    </main>
  );
}
