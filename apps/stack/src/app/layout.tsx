import type { Metadata } from "next";
import { Geist, Geist_Mono, Source_Serif_4 } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const sourceSerif = Source_Serif_4({
  variable: "--font-source-serif",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL("https://gnomestack.com"),
  title: {
    default: "Gnomestack",
    template: "%s · Gnomestack",
  },
  description:
    "Read and write paid newsletters on the DemocracyCraft server. Subscribe to writers you love, or start your own publication, priced in server currency.",
  openGraph: {
    type: "website",
    siteName: "Gnomestack",
    title: "Gnomestack",
    description: "Read and write paid newsletters on the DemocracyCraft server. Subscribe to writers you love, or start your own publication.",
  },
  twitter: {
    card: "summary_large_image",
    title: "Gnomestack",
    description: "Read and write paid newsletters on the DemocracyCraft server.",
  },
};

// Applied before first paint so a dark-theme reader never flashes the light
// theme. Preference lives in localStorage ("light" | "dark"); anything else
// follows the system. Must stay in sync with THEME_KEY in lib/theme-store.ts.
const THEME_INIT = `try{var t=localStorage.getItem("gnomestack:theme");if(t==="dark"||(t!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches))document.documentElement.dataset.theme="dark"}catch(e){}`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      // The theme script mutates <html data-theme> before hydration.
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} ${sourceSerif.variable} h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
      </head>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
