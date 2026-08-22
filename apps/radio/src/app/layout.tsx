import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { headers } from "next/headers";
import "./globals.css";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "GnomeRadio",
  description: "The DemocracyCraft radio station.",
};

/**
 * Routes that render without the station chrome: the bare popout window, the silent
 * launcher tile embedded on partner sites, and the studio console, which brings its
 * own shell.
 *
 * The path comes from the x-pathname header that proxy.ts sets. A layout is NOT
 * re-rendered on a client-side navigation, so this check is only correct when the
 * route is entered by a full document load. Both bare-window routes are opened with
 * window.open, which is always a full load. Links between the station and the studio
 * must therefore be plain anchors rather than next/link, or the wrong chrome sticks
 * (apps/pay hit exactly this and moved the check client-side instead).
 */
const BARE_ROUTES = ["/popout", "/launcher", "/admin"];

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const pathname = (await headers()).get("x-pathname") ?? "/";
  const bare = BARE_ROUTES.some((p) => pathname === p || pathname.startsWith(`${p}/`) || pathname.startsWith(`${p}?`));

  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        {bare ? (
          children
        ) : (
          <>
            <a href="#main" className="gf-skip">
              Skip to content
            </a>
            <SiteHeader />
            {/*
              A persistent player belongs HERE, in the layout, not in the page at "/".
              A page unmounts on every client-side navigation, which tears down its
              audio element and stops playback mid-song; the layout survives.

              The landmark lives here rather than in PageShell because loading.tsx and
              page.tsx both render a shell. When they each emitted their own
              <main id="main">, the streamed fallback and the resolved page produced two
              main landmarks with the same id, and the skip link above pointed at
              whichever the browser saw first.
            */}
            <main id="main" className="flex flex-1 flex-col">
              {children}
            </main>
            <SiteFooter />
          </>
        )}
      </body>
    </html>
  );
}
