import type { MetadataRoute } from "next";
import { DENIED_CRAWLER_NAMES } from "@/lib/crawlers";

/**
 * Allow public content; keep private/account routes out of search indexes; refuse
 * the harvest-only crawlers wholesale (policy and list: src/lib/crawlers.ts),
 * politely here and with a 403 in src/proxy.ts.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/dashboard", "/admin", "/settings", "/wallet", "/link", "/signin", "/inbox", "/library", "/notifications", "/write", "/api/"],
      },
      ...DENIED_CRAWLER_NAMES.map((userAgent) => ({ userAgent, disallow: "/" })),
    ],
    sitemap: "https://gnomestack.com/sitemap.xml",
  };
}
