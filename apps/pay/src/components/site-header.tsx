import Link from "next/link";
import { getCurrentUser, signIn, signOut } from "@/lib/auth";
import { HeaderNav, type NavItem } from "./header-nav";
import { EstateMenu } from "@/components/estate-menu";
import { HideOnAdmin } from "@/components/hide-on-admin";

/**
 * The one persistent player shell for GnomePay. Rendered from the root layout so
 * every page (wallet, advertise, publish, auth) inherits the same nav + account
 * cluster instead of hand-rolling its own header. The admin routes render their
 * own .adm console shell; HideOnAdmin keeps the player header out of them (the
 * check must be client-side, see hide-on-admin.tsx).
 */
export async function SiteHeader() {
  const user = await getCurrentUser();
  const nav: NavItem[] = [
    { href: "/wallet", label: "Wallet" },
    { href: "/ads", label: "Advertise" },
    { href: "/publishers", label: "Publish ads" },
    { href: "/link", label: "Link" },
  ];
  if (user && user.role !== "USER") nav.push({ href: "/admin", label: "Admin" });

  return (
    <HideOnAdmin>
      <header
        className="sticky top-0 z-40 border-b border-[color:var(--gf-border)]"
        style={{ background: "color-mix(in srgb, var(--gf-bg) 90%, transparent)", backdropFilter: "blur(8px)" }}
      >
        <div className="mx-auto flex w-full max-w-6xl items-center gap-4 px-4 py-2.5 sm:px-6">
          <Link href="/" className="flex shrink-0 items-center gap-1.5 font-semibold tracking-tight">
            <span aria-hidden>🪙</span> GnomePay
          </Link>
          {user ? <HeaderNav items={nav} /> : null}
          <div className="ml-auto flex shrink-0 items-center gap-3 text-sm">
            <EstateMenu />
            {user ? (
              <>
                <span className="hidden text-[color:var(--gf-muted)] sm:inline">{user.name}</span>
                <form
                  action={async () => {
                    "use server";
                    await signOut({ redirectTo: "/" });
                  }}
                >
                  <button className="gf-btn gf-btn-sm gf-btn-ghost">Sign out</button>
                </form>
              </>
            ) : (
              <form
                action={async () => {
                  "use server";
                  await signIn("discord", { redirectTo: "/" });
                }}
              >
                <button className="gf-btn gf-btn-sm gf-btn-primary">Sign in</button>
              </form>
            )}
          </div>
        </div>
      </header>
    </HideOnAdmin>
  );
}
