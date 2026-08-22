import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getPublicationBySlug } from "@/lib/publications";
import { getViewerEntitlement, getUnlockedPostIds } from "@/lib/access";
import { getCurrentUser } from "@/lib/auth";
import { isSiteAdmin } from "@/lib/rbac";
import { isModerated, isPublicationPubliclyServable, moderationLabel } from "@/lib/moderation";
import { prisma } from "@/lib/db";
import { getUserBalance } from "@/lib/ledger";
import { renderMarkdown } from "@/lib/markdown";
import { coverImageStyle, sizedUpload } from "@/lib/cover";
import { formatMoney, toMoneyString } from "@/lib/money";
import { McHead } from "@/components/mc-head";
import { AuthorName } from "@/components/author-name";
import { LocalDate } from "@/components/local-date";
import { FollowButton } from "@/components/forms/follow-button";
import { SubscribeForm } from "@/components/forms/subscribe-form";
import { BuyPassForm } from "@/components/forms/buy-pass-form";
import { AiSlopBadge } from "@/components/ai-slop-badge";
import { AiFlagControl } from "@/components/forms/ai-flag-control";
import { FeatureControl } from "@/components/forms/feature-control";
import { PostStats } from "@/components/post-stats";
import { ShareButton } from "@/components/share-button";
import { ReportButton } from "@/components/report-button";
import { CoverImage } from "@/components/cover-image";
import { Emoji } from "@/components/emoji";
import type { PostListItem } from "@/lib/publications";

export async function generateMetadata({ params }: { params: Promise<{ pub: string }> }): Promise<Metadata> {
  const { pub } = await params;
  const p = await getPublicationBySlug(pub);
  if (!p) return { title: "Publication not found" };
  // A moderated (or moderated-owner) publication must not be indexed or leak its
  // title/description into share embeds.
  if (!isPublicationPubliclyServable(p.status, p.ownerModeration)) {
    return { title: "Not available", robots: { index: false } };
  }
  const url = `/p/${pub}`;
  return {
    title: p.title,
    description: p.description,
    alternates: { canonical: url, types: { "application/rss+xml": `${url}/rss.xml` } },
    openGraph: { type: "website", url, siteName: "Gnomestack", title: p.title, description: p.description },
    twitter: { card: "summary_large_image", title: p.title, description: p.description },
  };
}

export default async function PublicationPage({
  params,
  searchParams,
}: {
  params: Promise<{ pub: string }>;
  searchParams: Promise<{ tag?: string; page?: string }>;
}) {
  const { pub: pubSlug } = await params;
  const sp = await searchParams;
  const tag = sp.tag;
  const page = Math.max(1, Number(sp.page ?? "1") || 1);
  const user = await getCurrentUser();
  const hideAi = user?.hideAiSlop ?? false;
  const pub = await getPublicationBySlug(pubSlug, hideAi, tag?.trim() || undefined, page);
  if (!pub) notFound();

  const isOwner = !!user && user.id === pub.ownerId;
  const isAdmin = isSiteAdmin(user?.role);
  // ACTIVE is fully public. PAUSED and ARCHIVED stay publicly readable (paying
  // readers keep what they paid for; the buy surfaces go away below). Suspended,
  // banned, not-yet-approved, or moderated-owner publications are owner/team/admin
  // only.
  const publiclyViewable = isPublicationPubliclyServable(pub.status, pub.ownerModeration);
  const moderated = pub.status === "SUSPENDED" || pub.status === "BANNED" || isModerated(pub.ownerModeration);

  // Viewer standing: entitlement (for lock badges + current tier), follow state, balance.
  const accessPub = {
    id: pub.id,
    ownerId: pub.ownerId,
    subscriptionsEnabled: pub.subscriptionsEnabled,
    passesEnabled: pub.passesEnabled,
    perPostEnabled: pub.perPostEnabled,
  };
  const [ent, follow, balanceRaw, unlocked] = await Promise.all([
    getViewerEntitlement(user ? { id: user.id, role: user.role } : null, accessPub),
    user
      ? prisma.follow.findUnique({
          where: { publicationId_userId: { publicationId: pub.id, userId: user.id } },
          select: { id: true },
        })
      : Promise.resolve(null),
    user ? getUserBalance(user.id) : Promise.resolve(null),
    getUnlockedPostIds(user?.id ?? null, pub.posts.map((p) => p.id)),
  ]);
  const balance = balanceRaw ? toMoneyString(balanceRaw) : "0.00";
  const following = !!follow;

  // ent.isOwner also covers active co-owners/authors, who may preview any status.
  if (!publiclyViewable && !ent.isOwner && !isAdmin) notFound();

  // Buying is only offered on a live publication (purchase actions enforce this
  // server-side too; don't render forms that can only fail). A moderated owner
  // also takes the buy surfaces away.
  const buyable = pub.status === "ACTIVE" && !isModerated(pub.ownerModeration);

  // A reader who hides AI slop sees an explanation, not a bare 404. Team + admins always see it.
  if (pub.aiFlagged && hideAi && !ent.isOwner && !isAdmin) {
    return (
      <div className="max-w-xl mx-auto px-4 py-16 text-center space-y-4">
        <h1 className="gf-display text-2xl">Hidden by your AI-content filter</h1>
        <p className="text-[var(--gf-muted)] text-sm">
          This publication is flagged as AI-generated, and your settings hide flagged content.
        </p>
        <Link href="/settings" className="gf-link">
          Change the filter in Settings
        </Link>
      </div>
    );
  }
  const aboutHtml = renderMarkdown(pub.about);
  const aboutLong = pub.about.length > 600;

  // The owner's pinned post leads the archive (page 1, unfiltered view only).
  const posts =
    !tag && pub.postsPage === 1 && pub.pinnedPostId && pub.posts.some((p) => p.id === pub.pinnedPostId)
      ? [...pub.posts].sort((a, b) => Number(b.id === pub.pinnedPostId) - Number(a.id === pub.pinnedPostId))
      : pub.posts;

  const canShowSubscribe = pub.subscriptionsEnabled && pub.tiers.length > 0;
  const canShowPass = pub.passesEnabled && pub.passOptions.length > 0;

  return (
    <div>
      {/* Cover */}
      <div className="h-44 sm:h-60 bg-[var(--gf-surface-2)] overflow-hidden border-b border-[var(--gf-border)] relative z-0">
        {pub.coverImageUrl ? (
          <CoverImage
            src={pub.coverImageUrl}
            width={1280}
            eager
            className="w-full h-full object-cover"
            style={coverImageStyle(pub.coverPos)}
            fallbackClassName="w-full h-full flex items-center justify-center text-6xl opacity-20"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-6xl opacity-20"><Emoji e="🍄" /></div>
        )}
      </div>

      <div className="max-w-5xl mx-auto px-4">
        {/* Header card, explicit z-10 so it sits above the cover it overlaps */}
        <div className="gf-card p-6 -mt-12 relative z-10 flex flex-col sm:flex-row gap-5 sm:items-center">
          {pub.logoUrl ? (
            <CoverImage
              src={pub.logoUrl}
              width={320}
              eager
              className="w-20 h-20 rounded-xl object-cover border border-[var(--gf-border)] bg-[var(--gf-surface)] shadow-sm shrink-0"
              fallbackClassName="w-20 h-20 rounded-xl bg-[var(--gf-surface-2)] border border-[var(--gf-border)] flex items-center justify-center text-3xl shadow-sm shrink-0"
            />
          ) : (
            <div className="w-20 h-20 rounded-xl bg-[var(--gf-surface-2)] border border-[var(--gf-border)] flex items-center justify-center text-3xl shadow-sm shrink-0">
              <Emoji e="🍄" />
            </div>
          )}
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <Link href={`/?category=${encodeURIComponent(pub.category)}`} className="gf-badge gf-badge-primary">
                {pub.category}
              </Link>
              {pub.aiFlagged && <AiSlopBadge />}
            </div>
            <h1 className="gf-display text-3xl sm:text-4xl mt-2">{pub.title}</h1>
            <p className="text-[var(--gf-muted)] mt-1">{pub.description}</p>
            <div className="flex items-center flex-wrap gap-x-2 gap-y-1 mt-2 text-sm text-[var(--gf-faint)]">
              <McHead uuid={pub.ownerUuid} name={pub.ownerName} size={20} />
              <span>
                by{" "}
                <Link href={`/u/${pub.ownerHandle ?? pub.ownerId}`} className="hover:underline align-middle">
                  <AuthorName name={pub.ownerName} cosmetics={pub.ownerCosmetics} />
                </Link>
              </span>
              <span aria-hidden>·</span>
              <span className="tabular-nums">
                {pub.subscriberCount.toLocaleString()} subscriber{pub.subscriberCount === 1 ? "" : "s"}
              </span>
              <span aria-hidden>·</span>
              <span className="tabular-nums">
                {pub.followerCount.toLocaleString()} follower{pub.followerCount === 1 ? "" : "s"}
              </span>
              <span aria-hidden>·</span>
              <span className="tabular-nums">
                {pub.postCount.toLocaleString()} post{pub.postCount === 1 ? "" : "s"}
              </span>
              <span aria-hidden>·</span>
              <span>
                since <LocalDate iso={pub.createdAt} format="monthYear" />
              </span>
            </div>
          </div>
          <div className="flex flex-col gap-2 shrink-0">
            <ShareButton url={`/p/${pub.slug}`} title={pub.title} className="w-full!" />
            <a href={`/p/${pub.slug}/rss.xml`} className="gf-link text-xs text-center" title="Subscribe via RSS">
              RSS feed
            </a>
            {user && !isOwner && (
              <div className="text-center">
                <ReportButton targetType="PUBLICATION" targetId={pub.id} compact />
              </div>
            )}
            {!isOwner && (
              <FollowButton publicationId={pub.id} slug={pub.slug} following={following} authed={!!user} />
            )}
            {isOwner && (
              <Link href={`/dashboard/${pub.slug}`} className="gf-btn">
                Manage publication
              </Link>
            )}
            {pub.status !== "ACTIVE" && (
              <span className="gf-badge gf-badge-gold self-end">Preview · {pub.status}</span>
            )}
            {isAdmin && (
              <div className="self-end flex flex-col gap-2">
                <AiFlagControl kind="publication" id={pub.id} flagged={pub.aiFlagged} />
                <FeatureControl kind="publication" id={pub.id} featured={pub.featured} />
              </div>
            )}
          </div>
        </div>

        {moderated && (
          <div className="gf-inset px-4 py-3 text-sm mt-6 border-l-4 border-red-500">
            <p className="font-semibold">
              <Emoji e="🚫" label="Moderated" /> This publication is{" "}
              {moderationLabel(pub.status === "SUSPENDED" || pub.status === "BANNED" ? pub.status : pub.ownerModeration)} by
              moderators.
            </p>
            {pub.moderationReason && <p className="text-[var(--gf-muted)] mt-1 whitespace-pre-wrap">{pub.moderationReason}</p>}
            <p className="text-[var(--gf-faint)] text-xs mt-1">
              It&apos;s hidden from the public. Only you and the moderators can see this.
            </p>
          </div>
        )}
        {pub.status === "PAUSED" && (
          <div className="gf-inset px-4 py-3 text-sm mt-6">
            <Emoji e="⏸" label="Paused" /> This publication is paused. Published posts stay readable; subscriptions are on hold and won&apos;t renew
            until it resumes.
          </div>
        )}
        {pub.status === "ARCHIVED" && (
          <div className="gf-inset px-4 py-3 text-sm mt-6">
            <Emoji e="📦" label="Archived" /> This publication is archived. Nothing new is coming; posts and access you paid for stay readable, with no
            further charges.
          </div>
        )}

        <div className="grid lg:grid-cols-3 gap-8 py-8">
          {/* Posts lead: the archive is what readers came for. About/Team follow. */}
          <div className="lg:col-span-2 space-y-6">
            <section>
              <h2 className="gf-serif text-xl font-bold mb-3">
                {tag ? <>Posts tagged &quot;{tag}&quot;</> : "Posts"}{" "}
                {!tag && pub.postCount > 0 && (
                  <span className="text-[var(--gf-faint)] font-normal tabular-nums">({pub.postCount})</span>
                )}
                {tag && pub.posts.length > 0 && (
                  <span className="text-[var(--gf-faint)] font-normal tabular-nums">({pub.posts.length})</span>
                )}
                {tag && (
                  <Link href={`/p/${pub.slug}`} className="gf-link text-sm font-normal ml-2">
                    clear
                  </Link>
                )}
              </h2>
              {pub.posts.length === 0 ? (
                <div className="gf-card p-8 text-center text-[var(--gf-muted)]">
                  {tag ? (
                    <>No posts tagged &quot;{tag}&quot;.</>
                  ) : pub.postsPage > 1 ? (
                    <>
                      No posts this far back.{" "}
                      <Link href={`/p/${pub.slug}`} className="gf-link">
                        Back to latest →
                      </Link>
                    </>
                  ) : (
                    "No posts published yet."
                  )}
                </div>
              ) : (
                <ul className="gf-card divide-y divide-[var(--gf-border)]">
                  {posts.map((post) => (
                    <PostRow
                      key={post.id}
                      pubSlug={pub.slug}
                      post={post}
                      readable={isReadable(post, ent, unlocked.has(post.id))}
                      aiFlagged={post.aiFlagged || pub.aiFlagged}
                      pinned={!tag && pub.postsPage === 1 && post.id === pub.pinnedPostId}
                    />
                  ))}
                </ul>
              )}
              {(pub.hasMorePosts || pub.postsPage > 1) && (
                <div className="flex items-center justify-between text-sm mt-3">
                  {pub.postsPage > 1 ? (
                    <Link href={pageHref(pub.slug, tag, pub.postsPage - 1)} className="gf-link">
                      ← Newer posts
                    </Link>
                  ) : (
                    <span />
                  )}
                  {pub.hasMorePosts && (
                    <Link href={pageHref(pub.slug, tag, pub.postsPage + 1)} className="gf-link">
                      Older posts →
                    </Link>
                  )}
                </div>
              )}
            </section>

            {pub.about.trim() && (
              <section className="gf-card p-6">
                <h2 className="gf-label mb-2">About</h2>
                {aboutLong ? (
                  // A 20,000-char About used to render in FULL above the posts;
                  // long ones now collapse to a few lines.
                  <details className="group">
                    <summary className="cursor-pointer list-none">
                      <div
                        className="prose text-base! max-w-none! line-clamp-4 group-open:hidden"
                        dangerouslySetInnerHTML={{ __html: aboutHtml }}
                      />
                      <span className="gf-link text-sm group-open:hidden">Read more</span>
                      <span className="gf-link text-sm hidden group-open:inline">Collapse</span>
                    </summary>
                    <div className="prose text-base! max-w-none! mt-2" dangerouslySetInnerHTML={{ __html: aboutHtml }} />
                  </details>
                ) : (
                  <div className="prose text-base! max-w-none!" dangerouslySetInnerHTML={{ __html: aboutHtml }} />
                )}
              </section>
            )}

            {pub.team.length > 0 && (
              <section className="gf-card p-6">
                <h2 className="gf-label mb-2">Team</h2>
                <p className="text-sm text-[var(--gf-muted)]">
                  {pub.ownerName} (Founder)
                  {pub.team.map((m) => ` · ${m.name} (${m.role === "CO_OWNER" ? "Co-owner" : "Author"})`).join("")}
                </p>
              </section>
            )}
          </div>

          {/* Monetization sidebar (sticks as one unit so its cards never overlap
              each other). On phones the posts come first and the compact sticky
              bar below anchors down here - 1.5 screens of payment forms before
              any content overshot. */}
          <aside id="subscribe" className="space-y-5 lg:sticky lg:top-20 lg:self-start scroll-mt-20">
            {canShowSubscribe && buyable && (
              <div className="gf-card p-5 space-y-3">
                <h2 className="gf-serif text-lg font-bold">Subscribe</h2>
                {user ? (
                  <SubscribeForm
                    tiers={pub.tiers}
                    balance={balance}
                    currentTierLevel={ent.subTierLevel}
                    walletFrom={`/p/${pub.slug}`}
                  />
                ) : (
                  <SignInToBuy label="Sign in to subscribe" tiers={pub.tiers} from={`/p/${pub.slug}`} />
                )}
              </div>
            )}

            {canShowPass && buyable && (
              <div className="gf-card p-5 space-y-3">
                <h2 className="gf-serif text-lg font-bold">Passes</h2>
                {user ? (
                  <BuyPassForm passes={pub.passOptions} balance={balance} walletFrom={`/p/${pub.slug}`} />
                ) : (
                  <Link href={`/signin?from=${encodeURIComponent(`/p/${pub.slug}`)}`} className="gf-btn gf-btn-primary w-full!">
                    Sign in to buy a pass
                  </Link>
                )}
              </div>
            )}

            {!pub.hasPaidOptions && buyable && (
              <div className="gf-card p-5 text-sm text-[var(--gf-muted)]">
                This is a free publication. Follow it to get new posts in your inbox.
              </div>
            )}
          </aside>
        </div>
      </div>

      {/* Mobile: a compact sticky bar anchors down to the full pay cards. */}
      {buyable && (canShowSubscribe || canShowPass) && !ent.isOwner && ent.subTierLevel == null && !ent.hasValidPass && (
        <div className="lg:hidden sticky bottom-0 inset-x-0 z-30 border-t border-[var(--gf-border)] bg-[var(--gf-surface)]/95 backdrop-blur px-4 py-2.5">
          <a href="#subscribe" className="gf-btn gf-btn-primary w-full! text-sm!">
            {canShowSubscribe && pub.priceFrom
              ? `Subscribe · from $${formatMoney(pub.priceFrom)}/mo`
              : canShowSubscribe
                ? "Subscribe"
                : "Get a pass"}
          </a>
        </div>
      )}
    </div>
  );
}

/** /p/[pub] href carrying the tag filter and a page (page 1 drops the param). */
function pageHref(slug: string, tag: string | undefined, page: number): string {
  const params = new URLSearchParams();
  if (tag) params.set("tag", tag);
  if (page > 1) params.set("page", String(page));
  const qs = params.toString();
  return qs ? `/p/${slug}?${qs}` : `/p/${slug}`;
}

/** Best-effort read state for a list row (the post page enforces the real gate). */
function isReadable(
  post: PostListItem,
  ent: { isOwner: boolean; isAdmin: boolean; hasValidPass: boolean; subTierLevel: number | null },
  unlocked: boolean,
): boolean {
  if (ent.isOwner || ent.isAdmin) return true;
  if (post.visibility === "FREE") return true;
  if (post.freeAfter && Date.now() >= new Date(post.freeAfter).getTime()) return true; // timed early access elapsed
  if (unlocked || ent.hasValidPass) return true;
  // A granting subscription opens PAID outright; TIER is gated by level (checked on the post page).
  if (ent.subTierLevel != null && post.visibility === "PAID") return true;
  return false;
}

function PostRow({
  pubSlug,
  post,
  readable,
  aiFlagged,
  pinned = false,
}: {
  pubSlug: string;
  post: PostListItem;
  readable: boolean;
  aiFlagged: boolean;
  pinned?: boolean;
}) {
  const paid = post.visibility !== "FREE";
  const nowFree = paid && post.freeAfter != null && Date.now() >= new Date(post.freeAfter).getTime();
  return (
    <li>
      <Link href={`/p/${pubSlug}/${post.slug}`} className="flex gap-4 p-4 hover:bg-[var(--gf-surface-2)] transition-colors">
        {post.coverImageUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={sizedUpload(post.coverImageUrl, 320)}
            alt=""
            loading="lazy"
            decoding="async"
            className="w-24 h-16 rounded-lg object-cover border border-[var(--gf-border)] shrink-0 hidden sm:block"
          />
        )}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-0.5">
            {pinned && (
              <span aria-label="Pinned post" title="Pinned by the publication">
                <Emoji e="📌" />
              </span>
            )}
            {!paid || nowFree ? (
              <span className="gf-lock gf-lock-free">Free</span>
            ) : !readable ? (
              <span className="gf-lock"><Emoji e="🔒" /> Paid</span>
            ) : (
              <span className="gf-lock gf-lock-free">Unlocked</span>
            )}
            {post.publishedAt && (
              <span className="text-xs text-[var(--gf-faint)]">
                <LocalDate iso={post.publishedAt} />
              </span>
            )}
            {aiFlagged && <AiSlopBadge />}
          </div>
          <h3 className="gf-serif font-bold leading-snug line-clamp-2">{post.title}</h3>
          {post.subtitle && (
            <p className="text-sm text-[var(--gf-muted)] line-clamp-1 mt-0.5">{post.subtitle}</p>
          )}
          <PostStats views={post.viewCount} likes={post.likeCount} comments={post.commentCount} awards={post.awardCount} className="mt-1" />
        </div>
      </Link>
    </li>
  );
}

function SignInToBuy({ label, tiers, from }: { label: string; tiers: { monthlyPrice: string | null }[]; from: string }) {
  const cheapest = tiers.reduce<string | null>((min, t) => {
    if (t.monthlyPrice == null) return min;
    if (min == null || Number(t.monthlyPrice) < Number(min)) return t.monthlyPrice;
    return min;
  }, null);
  return (
    <div className="space-y-2">
      {cheapest && (
        <p className="text-sm text-[var(--gf-muted)]">
          From <span className="font-semibold text-[var(--gf-text)]">${formatMoney(cheapest)}/mo</span>.
        </p>
      )}
      <Link href={`/signin?from=${encodeURIComponent(from)}`} className="gf-btn gf-btn-primary w-full!">
        {label}
      </Link>
    </div>
  );
}
