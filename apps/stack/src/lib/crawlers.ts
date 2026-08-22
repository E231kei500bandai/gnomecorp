/**
 * Crawler policy, one line: agents that answer a user with a link stay, agents
 * that only harvest leave.
 *
 * Kept, deliberately: Googlebot, bingbot (also backs DuckDuckGo and Copilot),
 * Discordbot (the unfurl cards are the point), OAI-SearchBot and PerplexityBot
 * (AI search that sends referral clicks), user-initiated fetchers
 * (meta-externalfetcher, ChatGPT-User, WhatsApp), facebookexternalhit (link
 * previews), and Applebot, which feeds Siri/Spotlight search. Apple's TRAINING
 * control is the separate robots-only token Applebot-Extended, refused in
 * robots.txt; it never crawls under its own name, so it needs no 403.
 *
 * Denied: SEO backlink harvesters (Ahrefs, Semrush, SE Ranking, Moz, Majestic
 * and kin), which crawl so their employer can resell the index, and AI training
 * crawlers (Amazonbot, meta-externalagent, Bytespider, ClaudeBot, GPTBot,
 * CCBot), which have no referral path back. GPTBot is OpenAI's training-only
 * crawler and is distinct from the kept OAI-SearchBot and ChatGPT-User.
 *
 * Measured 2026-07-21 on gnomestats.com (the estate's worst case): crawler
 * agents were 99% of sampled requests, against one Googlebot hit. proxy.ts enforces
 * with a 403, which lands immediately but only binds agents that keep their
 * name; robots.ts carries the same refusal politely, the durable signal most of
 * these document honouring within a day.
 */
export const DENIED_CRAWLERS =
  /(Amazonbot|meta-externalagent|FacebookBot|AhrefsBot|SemrushBot|SERankingBacklinksBot|DotBot|MJ12bot|BLEXBot|DataForSeoBot|Barkrowler|SeekportBot|ImagesiftBot|Bytespider|ClaudeBot|GPTBot|CCBot)/i;

/**
 * The same agents by name for robots.txt, plus robots-only tokens that never
 * send requests under their own name (Applebot-Extended governs Apple's AI
 * training use of ordinary Applebot fetches).
 */
export const DENIED_CRAWLER_NAMES = [
  "Amazonbot",
  "meta-externalagent",
  "FacebookBot",
  "AhrefsBot",
  "SemrushBot",
  "SERankingBacklinksBot",
  "DotBot",
  "MJ12bot",
  "BLEXBot",
  "DataForSeoBot",
  "Barkrowler",
  "SeekportBot",
  "ImagesiftBot",
  "Bytespider",
  "ClaudeBot",
  "GPTBot",
  "CCBot",
  "Applebot-Extended",
];
