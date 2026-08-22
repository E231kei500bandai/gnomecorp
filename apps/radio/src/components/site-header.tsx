import Link from "next/link";
import { getCurrentUser, signOut } from "@/lib/auth";
import { canSeeAnyAdmin } from "@/lib/rbac";

/**
 * The public page is the radio and nothing else, so anonymous listeners get no
 * header at all. Staff get a quiet corner cluster: the studio link and sign out.
 *
 * Any entry added here must be a next/link. A client-side navigation keeps the
 * layout mounted so the player keeps playing across it, where a plain anchor would
 * do a full document load and cut the audio.
 */
export async function SiteHeader() {
  const user = await getCurrentUser();
  if (!user) return null;

  return (
    <header className="absolute right-3 top-3 z-40 flex items-center gap-2 text-sm">
      {canSeeAnyAdmin(user.role) && (
        <Link href="/admin" className="gf-btn gf-btn-sm gf-btn-ghost">
          Studio
        </Link>
      )}
      <form
        action={async () => {
          "use server";
          await signOut({ redirectTo: "/" });
        }}
      >
        <button className="gf-btn gf-btn-sm gf-btn-ghost">Sign out</button>
      </form>
    </header>
  );
}
