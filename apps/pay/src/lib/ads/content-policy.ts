import "@/lib/server-guard";
import { env } from "@/lib/env";

/**
 * Landing-page + campaign-name content policy, enforced in CODE (not only by a human
 * reviewer) at submit-for-review, on edits to a servable campaign, and on the periodic
 * landing recheck. A hard keyword blocklist bans the owner-prohibited categories
 * (gambling, adult, obvious scams); ADS_BLOCKED_DOMAINS blocks specific hosts; an
 * optional ADS_LANDING_ALLOWLIST restricts landings to named domains for a locked-down
 * launch. Manual admin review stays the second layer; this is the floor, not the
 * ceiling, and it closes the approve-then-swap-landing bait-and-switch.
 */

const BANNED_KEYWORDS = [
  // Gambling (owner policy: banned estate-wide)
  "casino", "gambl", "roulette", "blackjack", "sportsbook", "betting", "sweepstake",
  "lottery", "jackpot", "wager", "baccarat", "slot machine",
  // Banking / financial services (owner policy: banned)
  "bank", "loan", "mortgage", "credit union", "savings account", "forex", "brokerage",
  // Adult
  "porn", "xxx", "escort", "onlyfans", "nsfw",
  // Obvious scams / prohibited finance
  "ponzi", "get-rich", "getrich", "payday loan", "viagra", "cialis",
];

/**
 * A keyword must START a word ("banking" and "casinos" match; "Burbank" and
 * "riverbank" do not) and may continue into a longer word so stems still catch
 * variants. The trailing run is captured so the error can name the actual word
 * that matched ("gambling", not the "gambl" stem).
 */
const KEYWORD_PATTERNS = BANNED_KEYWORDS.map(
  (k) =>
    new RegExp(
      `(?<![a-z0-9])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[\s-]+/g, "[\\s_-]*")}[a-z]*`,
    ),
);

/** The banned word found in `text` (as written, suffix included), or null. */
function findBannedTerm(text: string): string | null {
  const lower = text.toLowerCase();
  for (const re of KEYWORD_PATTERNS) {
    const m = re.exec(lower);
    if (m) return m[0];
  }
  return null;
}

export interface ContentPolicyResult {
  ok: boolean;
  reason?: string;
  /** Which input tripped the keyword blocklist (for field-level error placement). */
  field?: "name" | "landingUrl";
  /** The matched banned word, as it appears in the input. */
  term?: string;
}

function registrableHost(u: URL): string {
  // Strip a FQDN trailing dot ("blocked.com." resolves the same as "blocked.com" but
  // would defeat the suffix match) AND a leading www before matching.
  return u.hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
}

function domainMatch(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * Screen a campaign's name + landing URL against the policy. Pure over env config, so
 * it is safe to call from a server action or a worker job.
 */
export function checkContent(input: { name: string; landingUrl: string }): ContentPolicyResult {
  let url: URL;
  try {
    url = new URL(input.landingUrl);
  } catch {
    return { ok: false, reason: "Enter a valid landing URL.", field: "landingUrl" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: "Landing URL must start with http:// or https://.", field: "landingUrl" };
  }
  const host = registrableHost(url);

  const allow = env.adsLandingAllowlist();
  if (allow.length > 0 && !allow.some((d) => domainMatch(host, d))) {
    return {
      ok: false,
      reason: `During launch, landing pages are limited to: ${allow.join(", ")}.`,
      field: "landingUrl",
    };
  }

  if (env.adsBlockedDomains().some((d) => domainMatch(host, d))) {
    return { ok: false, reason: "That landing domain is not allowed.", field: "landingUrl" };
  }

  const nameHit = findBannedTerm(input.name);
  if (nameHit) {
    return {
      ok: false,
      reason: `Content policy: the campaign name contains "${nameHit}". Gambling, banking, adult, and high-risk finance ads are not allowed.`,
      field: "name",
      term: nameHit,
    };
  }
  const urlHit = findBannedTerm(input.landingUrl);
  if (urlHit) {
    return {
      ok: false,
      reason: `Content policy: the landing URL contains "${urlHit}". Gambling, banking, adult, and high-risk finance ads are not allowed.`,
      field: "landingUrl",
      term: urlHit,
    };
  }

  return { ok: true };
}
