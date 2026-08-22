"use client";

import { usePathname } from "next/navigation";

/**
 * Client-side /admin opt-out for root-layout chrome (header, footer). The root
 * layout renders once and is cached across client-side navigations, so a
 * server-side headers() path check goes stale: the player footer leaked into
 * the admin console after a soft nav, and leaving /admin left player pages
 * bare. usePathname re-evaluates on every navigation.
 */
export function HideOnAdmin({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  if (path.startsWith("/admin")) return null;
  return <>{children}</>;
}
