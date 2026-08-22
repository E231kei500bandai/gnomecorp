import type { MetadataRoute } from "next";
import { DENIED_CRAWLER_NAMES } from "@/lib/crawlers";

/**
 * Campaign pages are the public product; account, money, and admin surfaces stay
 * out of search indexes; the harvest-only crawlers (policy and list:
 * src/lib/crawlers.ts) are refused wholesale, politely here and with a 403 in
 * src/proxy.ts.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/admin", "/api/", "/dashboard", "/wallet", "/link", "/signin", "/settings", "/start"],
      },
      ...DENIED_CRAWLER_NAMES.map((userAgent) => ({ userAgent, disallow: "/" })),
    ],
  };
}
