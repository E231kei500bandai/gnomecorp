/**
 * /wallet href carrying where the buyer came from and the total the purchase
 * needs, so the deposit round-trip (site -> Minecraft -> site) can hand them
 * straight back to what they were buying. Client-safe: no server imports.
 */
export function walletHref(from?: string | null, need?: string | null): string {
  const p = new URLSearchParams();
  if (from) p.set("from", from);
  if (need) p.set("need", need);
  const qs = p.toString();
  return qs ? `/wallet?${qs}` : "/wallet";
}
