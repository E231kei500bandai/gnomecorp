import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { isModerated, isServingStatus } from "@/lib/moderation";

/**
 * Creator-configured Discord delivery. The audience lives in Discord, so a
 * publication can point a webhook at its own server/channel and every newly
 * published post gets announced there as a rich embed.
 *
 * Everything here is BEST-EFFORT: a Discord outage or a deleted webhook must
 * never break publishing. Failures are logged and swallowed.
 */

const SITE = "https://gnomestack.com";
const EMBED_COLOR = 0x9a3412; // ember, matches the OG cards

const WEBHOOK_RE = /^https:\/\/(discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)\/api\/webhooks\/\d+\/[\w-]+$/;

/** Is this a plausible Discord webhook URL? (Validated on save and before send.) */
export function isDiscordWebhookUrl(url: string): boolean {
  return WEBHOOK_RE.test(url.trim());
}

interface AnnounceInput {
  webhookUrl: string;
  pubTitle: string;
  postTitle: string;
  subtitle: string | null;
  path: string; // site-relative post path
  coverImageUrl: string | null;
  paid: boolean;
  test?: boolean;
}

/** POST one post-announcement embed to a webhook. Returns whether Discord accepted it. */
export async function sendPostEmbed(a: AnnounceInput): Promise<boolean> {
  if (!isDiscordWebhookUrl(a.webhookUrl)) return false;
  // Discord needs absolute URLs; volume uploads go out as sized variants.
  const cover = a.coverImageUrl
    ? a.coverImageUrl.startsWith("/uploads/")
      ? `${SITE}${a.coverImageUrl}?w=1280`
      : a.coverImageUrl
    : null;
  const body = {
    embeds: [
      {
        title: a.postTitle.slice(0, 256),
        url: `${SITE}${a.path}`,
        description: [a.test ? "(test announcement)" : null, a.subtitle?.slice(0, 350) ?? null, a.paid ? "🔒 Paid post" : "Free post"]
          .filter(Boolean)
          .join("\n\n"),
        color: EMBED_COLOR,
        author: { name: a.pubTitle.slice(0, 256), url: `${SITE}${a.path.split("/").slice(0, 3).join("/")}` },
        ...(cover ? { image: { url: cover } } : {}),
        footer: { text: "Gnomestack" },
      },
    ],
    allowed_mentions: { parse: [] }, // an announcement never pings anyone
  };
  try {
    const res = await fetch(a.webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) console.error("discord webhook rejected", res.status, await res.text().catch(() => ""));
    return res.ok;
  } catch (e) {
    console.error("discord webhook failed", e);
    return false;
  }
}

/**
 * Announce a just-published post to its publication's webhook (if configured)
 * AND to every subscriber/follower who configured their own reader webhook.
 * Loads everything it needs; call it AFTER the publish commit, fire-and-forget.
 */
export async function announcePostPublished(postId: string): Promise<void> {
  try {
    const post = await prisma.post.findUnique({
      where: { id: postId },
      select: {
        slug: true,
        title: true,
        subtitle: true,
        visibility: true,
        status: true,
        moderation: true,
        coverImageUrl: true,
        authorId: true,
        publicationId: true,
        author: { select: { moderation: true } },
        publication: { select: { slug: true, title: true, status: true, discordWebhookUrl: true, owner: { select: { moderation: true } } } },
      },
    });
    if (!post || post.status !== "PUBLISHED") return;
    // Don't announce moderated content. Guards the scheduled-publish edge: a post
    // can be flipped to PUBLISHED by the worker after its author/publication was
    // moderated, so re-derive the public-visibility cascade before delivery.
    if (
      isModerated(post.moderation) ||
      isModerated(post.author.moderation) ||
      isModerated(post.publication.owner.moderation) ||
      !isServingStatus(post.publication.status)
    ) {
      return;
    }

    const embed = {
      pubTitle: post.publication.title,
      postTitle: post.title,
      subtitle: post.subtitle,
      path: `/p/${post.publication.slug}/${post.slug}`,
      coverImageUrl: post.coverImageUrl,
      paid: post.visibility !== "FREE",
    };

    if (post.publication.discordWebhookUrl) {
      await sendPostEmbed({ webhookUrl: post.publication.discordWebhookUrl, ...embed });
    }

    // Reader delivery: the same recipient set as the in-app inbox/notification
    // (followers + active or in-grace subscribers), minus the author. The
    // embed carries title/subtitle/link only, so paid bodies never leak.
    const urls = await readerWebhookUrls(post.publicationId, post.authorId);
    for (let i = 0; i < urls.length; i += 5) {
      await Promise.all(urls.slice(i, i + 5).map((webhookUrl) => sendPostEmbed({ webhookUrl, ...embed })));
    }
  } catch (e) {
    console.error("announcePostPublished failed", e);
  }
}

/** Webhook URLs of a publication's readers (followers + granting subscribers),
 *  deduped per user and per URL. Bounded so a publish can't fan out unboundedly. */
async function readerWebhookUrls(publicationId: string, excludeUserId: string): Promise<string[]> {
  const [follows, subs] = await Promise.all([
    prisma.follow.findMany({
      where: { publicationId, user: { discordWebhookUrl: { not: null } } },
      select: { userId: true, user: { select: { discordWebhookUrl: true } } },
      take: 500,
    }),
    prisma.subscription.findMany({
      where: { publicationId, status: { in: ["ACTIVE", "PAST_DUE"] }, subscriber: { discordWebhookUrl: { not: null } } },
      select: { subscriberId: true, subscriber: { select: { discordWebhookUrl: true } } },
      take: 500,
    }),
  ]);
  const byUser = new Map<string, string>();
  for (const f of follows) {
    if (f.userId !== excludeUserId && f.user.discordWebhookUrl) byUser.set(f.userId, f.user.discordWebhookUrl);
  }
  for (const s of subs) {
    if (s.subscriberId !== excludeUserId && s.subscriber.discordWebhookUrl) byUser.set(s.subscriberId, s.subscriber.discordWebhookUrl);
  }
  return [...new Set(byUser.values())];
}
