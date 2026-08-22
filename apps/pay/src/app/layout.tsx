import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "GnomePay",
  description: "Unified identity and payments across the GnomeCorp sites.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <head>
        {/* The site is already dark; DarkReader repainting it breaks the admin
            charts (inline var() backgrounds), so ask it to stand down. In the
            root layout the tag ships in the first HTML chunk, early enough for
            the extension's scan. */}
        <meta name="darkreader-lock" />
      </head>
      <body className="flex min-h-full flex-col">
        <a href="#main" className="gf-skip">
          Skip to content
        </a>
        <SiteHeader />
        {children}
        <SiteFooter />
      </body>
    </html>
  );
}
