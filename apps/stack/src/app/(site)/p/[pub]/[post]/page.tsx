import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getPostRecord, getComments, getMoreFromPublication, getElsewherePosts } from "@/lib/posts";
import { getPostAccess, hasPaidStanding } from "@/lib/access";
import { resolveRoleFrom, canSeeUnpublished, canEditPost, canManagePublication } from "@/lib/permissions";
import { getCurrentUser } from "@/lib/auth";
import { getSiteSettings } from "@/lib/site-settings";
import { getRemovedPostMediaUrls } from "@/lib/post-media";
import { prisma } from "@/lib/db";
import { getUserBalance } from "@/lib/ledger";
import { renderMarkdown, previewMarkdown } from "@/lib/markdown";
import { getPostPolls } from "@/lib/polls";
import { isSiteAdmin } from "@/lib/rbac";
import { isModerated, isPublicationPubliclyServable, isPostPubliclyVisible, moderationLabel } from "@/lib/moderation";
import { money, toMoneyString } from "@/lib/money";
import { coverImageStyle, parseCoverPos, sizedUpload } from "@/lib/cover";
import { toCosmetics, type NameCosmetics } from "@/lib/name-style";
import { McHead } from "@/components/mc-head";
import { AuthorName } from "@/components/author-name";
import { LocalDate } from "@/components/local-date";
import { PostArticle } from "@/components/post-article";
import { PostBody } from "@/components/post-body";
import { Paywall } from "@/components/paywall";
import { Comments } from "@/components/comments";
import { PostReactions } from "@/components/post-reactions";
import { getPostAwardSummary } from "@/lib/awards/read";
import type { Reaction } from "@/lib/actions/posts";
import { ReportButton } from "@/components/report-button";
import { ViewTracker } from "@/components/view-tracker";
import { PostOwnerControls } from "@/components/forms/post-owner-controls";
import { FollowButton } from "@/components/forms/follow-button";
import { BookmarkButton } from "@/components/bookmark-button";
import { PostCard } from "@/components/post-card";
import { isBookmarked } from "@/lib/reader";
import { AiSlopBadge } from "@/components/ai-slop-badge";
import { AiFlagControl } from "@/components/forms/ai-flag-control";
import { FeatureControl } from "@/components/forms/feature-control";
import { PostModerationControl } from "@/components/forms/post-moderation-control";
import { SendToWebhookControl } from "@/components/forms/send-to-webhook-control";
import { ShareButton } from "@/components/share-button";
import { CoverImage } from "@/components/cover-image";
import { Emoji } from "@/components/emoji";
import type { TierView, PassOptionView } from "@/lib/publications";
import type { Prisma } from "@/generated/prisma/client";

type DecimalLike = Prisma.Decimal | null;

function toTierView(t: {
  id: string;
  name: string;
  description: string;
  monthlyPrice: DecimalLike;
  weeklyPrice: DecimalLike;
  benefits: string | null;
  level: number;
}): TierView {
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    monthlyPrice: t.monthlyPrice != null ? toMoneyString(money(t.monthlyPrice.toString())) : null,
    weeklyPrice: t.weeklyPrice != null ? toMoneyString(money(t.weeklyPrice.toString())) : null,
    benefits: t.benefits,
    level: t.level,
  };
}

function toPassView(p: { id: string; name: string; durationDays: number; price: Prisma.Decimal }): PassOptionView {
  return { id: p.id, name: p.name, durationDays: p.durationDays, price: toMoneyString(money(p.price.toString())) };
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ pub: string; post: string }>;
}): Promise<Metadata> {
  const { pub, post } = await params;
  const rec = await getPostRecord(pub, post);
  if (!rec) return { title: "Post not found" };
  // Drafts/pending/scheduled posts must not leak their titles into share embeds
  // or search results before the author publishes. Same for moderated posts (or a
  // moderated author / publication owner) and posts under a non-serving publication.
  const publiclyVisible = isPostPubliclyVisible({
    postStatus: rec.post.status,
    postModeration: rec.post.moderation,
    authorModeration: rec.post.author.moderation,
    pubStatus: rec.pub.status,
    ownerModeration: rec.pub.owner.moderation,
  });
  if (!publiclyVisible) {
    return { title: "Not available", robots: { index: false } };
  }
  const description = rec.post.subtitle ?? rec.pub.description;
  const url = `/p/${pub}/${post}`;
  return {
    title: `${rec.post.title} · ${rec.pub.title}`,
    description,
    alternates: { canonical: url },
    openGraph: {
      type: "article",
      url,
      siteName: "Gnomestack",
      title: rec.post.title,
      description,
      ...(rec.post.publishedAt ? { publishedTime: rec.post.publishedAt.toISOString() } : {}),
    },
    twitter: { card: "summary_large_image", title: rec.post.title, description },
  };
}

export default async function PostPage({
  params,
  searchParams,
}: {
  params: Promise<{ pub: string; post: string }>;
  searchParams: Promise<{ preview?: string }>;
}) {
  const { pub: pubSlug, post: postSlug } = await params;
  const previewParam = (await searchParams).preview?.trim();
  const rec = await getPostRecord(pubSlug, postSlug);
  if (!rec) notFound();
  const { pub, post } = rec;

  const user = await getCurrentUser();
  const viewer = user ? { id: user.id, role: user.role } : null;
  const isOwner = !!user && user.id === pub.ownerId;
  const isAdmin = isSiteAdmin(user?.role);

  // Publication role, for edit + draft-visibility capabilities (co-owners, authors).
  const member =
    user && user.id !== pub.ownerId
      ? await prisma.publicationMember.findUnique({
          where: { publicationId_userId: { publicationId: pub.id, userId: user.id } },
          select: { id: true, role: true, status: true },
        })
      : null;
  const ctx = resolveRoleFrom({ userId: user?.id ?? null, ownerId: pub.ownerId, siteRole: user?.role ?? null, member });

  // A secret preview link opens an unpublished post for anyone who has it
  // (the author shares it with a source or proofreader; no team invite needed).
  const tokenPreview =
    post.status !== "PUBLISHED" && !!previewParam && !!post.previewToken && previewParam === post.previewToken;

  // Drafts / pending posts are visible only to the team (and the post's own author) + admins.
  if (post.status !== "PUBLISHED" && !canSeeUnpublished(post, ctx) && !tokenPreview) notFound();

  // The publication's status gates its posts too, not just its index page. A
  // SUSPENDED/BANNED (moderation) or not-yet-approved publication - or one whose
  // owner is moderated - must not keep serving content through direct links and
  // Discord embeds; PAUSED and ARCHIVED stay readable so paying readers keep what
  // they paid for.
  const pubServesPosts = isPublicationPubliclyServable(pub.status, pub.owner.moderation);
  // Per-post moderation: a suspended/banned post, or one whose author is moderated,
  // is hidden from the public - including secret preview-token links (a takedown
  // can't be bypassed by sharing the link). The team + admins still see it (banner).
  const postModerated = isModerated(post.moderation) || isModerated(post.author.moderation);
  if ((!pubServesPosts || postModerated) && ctx.role === null && !isAdmin) notFound();

  // A reader who hides AI slop sees an explanation, not a bare 404 (shared links
  // landing nowhere read as broken). The team + admins always see the work.
  if ((!!post.aiFlaggedAt || !!pub.aiFlaggedAt) && (user?.hideAiSlop ?? false) && !isAdmin && ctx.role === null) {
    return (
      <div className="max-w-xl mx-auto px-4 py-16 text-center space-y-4">
        <h1 className="gf-display text-2xl">Hidden by your AI-content filter</h1>
        <p className="text-[var(--gf-muted)] text-sm">
          This post is flagged as AI-generated, and your settings hide flagged content.
        </p>
        <Link href="/settings" className="gf-link">
          Change the filter in Settings
        </Link>
      </div>
    );
  }

  // "View as reader": the team sees exactly what a stranger without access
  // gets - the teaser and the paywall. No creator had ever seen their own paywall.
  const viewAsReader = previewParam === "reader" && post.status === "PUBLISHED" && (canEditPost(post, ctx) || isAdmin);
  const access = viewAsReader
    ? await getPostAccess(null, post, pub)
    : tokenPreview && !canSeeUnpublished(post, ctx)
      ? ({
          canRead: true,
          paywalled: false,
          reason: "draft" as const,
          options: { canSubscribe: false, canBuyPass: false, unlockPrice: null },
        } satisfies Awaited<ReturnType<typeof getPostAccess>>)
      : await getPostAccess(viewer, post, pub);

  // Reading via a pass: surface the entitlement and when it ends (passes
  // otherwise lapse with no warning and no visible end date anywhere).
  const passInfo =
    access.canRead && access.reason === "pass" && user
      ? await prisma.pass.findFirst({
          where: { publicationId: pub.id, holderId: user.id, expiresAt: { gt: new Date() } },
          orderBy: { expiresAt: "desc" },
          select: { expiresAt: true },
        })
      : null;

  const [balanceRaw, comments, myReaction, related, siteSettings, removedMedia, follow, elsewhere, polls] = await Promise.all([
    user ? getUserBalance(user.id) : Promise.resolve(null),
    getComments(post.id),
    user
      ? prisma.postLike.findUnique({
          where: { postId_userId: { postId: post.id, userId: user.id } },
          select: { value: true },
        })
      : Promise.resolve(null),
    getMoreFromPublication(pub.id, post.id, 4),
    getSiteSettings(),
    getRemovedPostMediaUrls(post.id),
    user
      ? prisma.follow.findUnique({
          where: { publicationId_userId: { publicationId: pub.id, userId: user.id } },
          select: { id: true },
        })
      : Promise.resolve(null),
    post.status === "PUBLISHED" ? getElsewherePosts(pub.id, 4, user?.hideAiSlop ?? false) : Promise.resolve([]),
    access.canRead ? getPostPolls(post.id, post.author.id, viewer, post.status === "PUBLISHED") : Promise.resolve([]),
  ]);
  const saved = post.status === "PUBLISHED" ? await isBookmarked(user?.id ?? null, post.id) : false;
  const balance = balanceRaw ? toMoneyString(balanceRaw) : "0.00";
  const initialReaction: Reaction = myReaction?.value === -1 ? "dislike" : myReaction?.value === 1 ? "like" : "none";
  // "Creator + admin only" dislike count: the post's author / team (who can edit it) and admins.
  const showDislikeCount = isAdmin || canEditPost(post, ctx);

  // Awards: the strip (with private senders visible to the author and admins), and
  // whether this viewer can send one (signed in, awards on, active publication, not
  // their own post).
  const canSeePrivateAwards = isAdmin || (!!user && user.id === post.authorId);
  const awardsEnabled = siteSettings?.awardsEnabled ?? true;
  const awardSummary =
    post.status === "PUBLISHED" && access.canRead ? await getPostAwardSummary(post.id, { canSeePrivate: canSeePrivateAwards }) : null;
  // Awardable independent of auth: a signed-out reader still sees the give-award
  // control in the bar (it routes to signin). The author's own post is never
  // awardable. A tip is a one-time gift the author can still receive and withdraw,
  // so any publication that still serves its posts qualifies (active, paused, or
  // archived); only suspended/draft publications, which aren't public, are excluded.
  const awardable = awardsEnabled && pubServesPosts && !postModerated && !(user && user.id === post.authorId);

  // Moderation banner shown to the team + admins (the public 404s above). Names the
  // takedown + its reason so the owner/author isn't left guessing why it's hidden.
  const moderationNotice = postModerated
    ? {
        subject: "This post",
        state: moderationLabel(isModerated(post.moderation) ? post.moderation : post.author.moderation),
        reason: post.moderationReason,
      }
    : !pubServesPosts
      ? {
          subject: "This publication",
          state: moderationLabel(pub.status === "SUSPENDED" || pub.status === "BANNED" ? pub.status : pub.owner.moderation),
          reason: pub.moderationReason,
        }
      : null;
  const signinHref = `/signin?from=${encodeURIComponent(`/p/${pub.slug}/${post.slug}`)}`;

  // Body: rendered with polls embedded when readable (see PostBody), otherwise a
  // teaser handed off to the paywall.
  const teaser = access.canRead ? null : previewMarkdown(post.body);
  const teaserHtml = teaser ? renderMarkdown(teaser.preview, { removed: removedMedia }) : null;

  const tiers = pub.tiers.map(toTierView);
  const passes = pub.passOptions.map(toPassView);
  const viewerPlan = !isOwner && !isAdmin ? await viewerSubPlan(user?.id, pub.id) : null;
  // Paid-readers-only commenting (team and admins are never gated).
  const commentsGated =
    pub.paidCommentsOnly && !isAdmin && ctx.role === null && !(await hasPaidStanding(user?.id ?? null, pub.id, post.id));

  const coverPos = parseCoverPos(post.coverPos);
  const nowFree = post.visibility !== "FREE" && !!post.freeAfter && Date.now() >= post.freeAfter.getTime();
  const willBeFree = post.visibility !== "FREE" && !!post.freeAfter && Date.now() < post.freeAfter.getTime();

  return (
    <article className="max-w-3xl mx-auto px-4 py-10">
      {post.status === "PUBLISHED" && !viewAsReader && <ViewTracker postId={post.id} />}
      {moderationNotice && (
        <div className="mb-6 rounded-lg border-l-4 border-red-500 bg-[var(--gf-surface-2)] px-4 py-3 text-sm">
          <p className="font-semibold">
            <span aria-hidden><Emoji e="🚫" /></span> {moderationNotice.subject} is {moderationNotice.state} by moderators.
          </p>
          {moderationNotice.reason && <p className="text-[var(--gf-muted)] mt-1 whitespace-pre-wrap">{moderationNotice.reason}</p>}
          <p className="text-[var(--gf-faint)] text-xs mt-1">It&apos;s hidden from the public. Only you and the moderators can see this.</p>
        </div>
      )}
      {viewAsReader && (
        <div className="mb-6 gf-inset flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
          <span>
            <span aria-hidden><Emoji e="👁" /></span> Reader preview: this is what someone without access sees.
          </span>
          <Link href={`/p/${pub.slug}/${post.slug}`} className="gf-link">
            Back to your view →
          </Link>
        </div>
      )}
      {tokenPreview && !canSeeUnpublished(post, ctx) && (
        <div className="mb-6 gf-inset px-4 py-3 text-sm">
          <span aria-hidden><Emoji e="🔗" /></span> Draft preview via a shared link. This post isn&apos;t published.
        </div>
      )}
      {canEditPost(post, ctx) && !viewAsReader && (
        <div className="mb-6">
          <PostOwnerControls
            postId={post.id}
            editHref={`/dashboard/${pub.slug}/${post.id}/edit`}
            published={post.status === "PUBLISHED"}
            canUnpublish={canManagePublication(ctx)}
            label={post.status === "PENDING_REVIEW" ? "This submission is awaiting review." : "You can edit this post."}
          />
        </div>
      )}
      {isAdmin && (
        <div className="mb-6 gf-inset flex flex-wrap items-center gap-3 px-4 py-3">
          <span className="text-sm text-[var(--gf-muted)] mr-auto">Admin moderation</span>
          <PostModerationControl postId={post.id} moderation={post.moderation} />
          <AiFlagControl kind="post" id={post.id} flagged={!!post.aiFlaggedAt} />
          <FeatureControl kind="post" id={post.id} featured={!!post.featuredAt} />
          <SendToWebhookControl postId={post.id} />
        </div>
      )}
      <header className="space-y-4">
        <Link href={`/p/${pub.slug}`} className="inline-flex items-center gap-2 text-sm text-[var(--gf-muted)] hover:text-[var(--gf-text)]">
          {pub.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={sizedUpload(pub.logoUrl, 320)} alt="" loading="lazy" decoding="async" className="w-5 h-5 rounded object-cover" />
          ) : (
            <span aria-hidden><Emoji e="🍄" /></span>
          )}
          {pub.title}
        </Link>

        {post.status === "PENDING_REVIEW" ? (
          <div className="gf-badge gf-badge-gold">Pending review · awaiting an owner&apos;s approval</div>
        ) : post.status !== "PUBLISHED" ? (
          <div className="gf-badge gf-badge-gold">Draft · not yet visible to readers</div>
        ) : null}

        <div className="flex items-center gap-2 flex-wrap">
          <VisibilityBadge visibility={post.visibility} paywalled={access.paywalled} nowFree={nowFree} />
          {(!!post.aiFlaggedAt || !!pub.aiFlaggedAt) && <AiSlopBadge />}
        </div>

        {willBeFree && post.freeAfter && (
          <div className="gf-inset flex items-center gap-2 px-3 py-2 text-sm">
            <span aria-hidden><Emoji e="⏳" /></span>
            <span>
              {access.paywalled ? "Free for everyone on " : "Early access. Free for everyone on "}
              <LocalDate iso={post.freeAfter.toISOString()} format="datetime" className="font-semibold" />
              {access.paywalled ? ". Subscribe or buy a pass to read it now." : "."}
            </span>
          </div>
        )}

        <h1 className="gf-display text-4xl sm:text-5xl">{post.title}</h1>
        {post.subtitle && <p className="text-xl text-[var(--gf-muted)] gf-serif">{post.subtitle}</p>}

        {post.tags.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {post.tags.map((t) => (
              <Link
                key={t}
                href={`/posts?tag=${encodeURIComponent(t)}`}
                title={`All posts tagged ${t}`}
                className="gf-badge hover:underline"
              >
                {t}
              </Link>
            ))}
            <Link
              href={`/p/${pub.slug}?tag=${encodeURIComponent(post.tags[0])}`}
              className="text-xs text-[var(--gf-faint)] hover:underline"
            >
              in {pub.title} →
            </Link>
          </div>
        )}

        <div className="flex items-center gap-3 pt-2 flex-wrap">
          <McHead uuid={post.author.minecraftLink?.uuid ?? null} name={post.author.displayName ?? post.author.name} size={40} />
          <div className="text-sm">
            <div className="font-semibold">
              <Link href={`/u/${post.author.handle ?? post.author.id}`} className="hover:underline">
                <AuthorName name={authorName(post.author)} cosmetics={authorCosmetics(post.author)} />
              </Link>
            </div>
            <div className="text-[var(--gf-faint)]">
              {post.publishedAt ? <LocalDate iso={post.publishedAt.toISOString()} format="longDate" /> : "Unpublished"}
            </div>
          </div>
          <div className="ml-auto flex items-center gap-2">
            {ctx.role === null && !isAdmin && (
              <FollowButton publicationId={pub.id} slug={pub.slug} following={!!follow} authed={!!user} className="text-sm! px-3! py-1.5!" />
            )}
            {post.status === "PUBLISHED" && <BookmarkButton postId={post.id} saved={saved} authed={!!user} />}
            <ShareButton url={`/p/${pub.slug}/${post.slug}`} title={post.title} />
          </div>
        </div>
      </header>

      {post.coverImageUrl && (
        <div className="aspect-[16/9] rounded-xl overflow-hidden bg-[var(--gf-surface-2)] border border-[var(--gf-border)] my-8">
          <CoverImage src={post.coverImageUrl} width={1280} eager className="w-full h-full object-cover" style={coverImageStyle(coverPos)} />
        </div>
      )}

      {passInfo && (
        <div className="mt-8 gf-inset flex items-center gap-2 px-3 py-2 text-sm">
          <span aria-hidden><Emoji e="🎟️" /></span>
          <span>
            Reading with your {pub.title} pass · expires{" "}
            <LocalDate iso={passInfo.expiresAt.toISOString()} format="datetime" className="font-semibold" />
          </span>
        </div>
      )}

      <div className="mt-8">
        {access.canRead ? (
          <PostBody body={post.body} polls={polls} removedMedia={removedMedia} authed={!!user} />
        ) : (
          <>
            <PostArticle html={teaserHtml ?? ""} teaser={teaser?.truncated ?? true} />
            <Paywall
              authed={!!user}
              postId={post.id}
              path={`/p/${pub.slug}/${post.slug}`}
              pubTitle={pub.title}
              balance={balance}
              tiers={tiers}
              passes={passes}
              canSubscribe={access.options.canSubscribe}
              canBuyPass={access.options.canBuyPass}
              unlockPrice={access.options.unlockPrice}
              currentTierLevel={viewerPlan?.level ?? null}
              currentInterval={viewerPlan?.interval ?? null}
              minTierLevel={post.visibility === "TIER" ? (post.minTierLevel ?? 0) : null}
            />
          </>
        )}
      </div>

      {user && !canEditPost(post, ctx) && (
        <div className="mt-4 flex justify-end">
          <ReportButton targetType="POST" targetId={post.id} compact />
        </div>
      )}

      {/* Engagement: reactions + comments (only on published, readable posts). */}
      {post.status === "PUBLISHED" && access.canRead && (
        <section className="mt-12 space-y-8">
          <PostReactions
            postId={post.id}
            initialLikeCount={post.likeCount}
            initialDislikeCount={post.dislikeCount}
            initialReaction={initialReaction}
            commentCount={comments.length}
            authed={!!user}
            showDislikeCount={showDislikeCount}
            awardSummary={awardSummary}
            awardable={awardable}
            signinHref={signinHref}
          />
          <div id="comments" className="scroll-mt-20">
            <Comments
              postId={post.id}
              gated={commentsGated}
              comments={comments}
              authed={!!user}
              viewerId={user?.id ?? null}
              stretchyAvatars={user?.stretchyAvatars ?? false}
              canModerate={isOwner || isAdmin}
              mediaEnabled={siteSettings?.commentMediaEnabled ?? true}
            />
          </div>
        </section>
      )}

      {related.length > 0 && (
        <section className="mt-12 border-t border-[var(--gf-border)] pt-8">
          <h2 className="gf-serif text-xl font-bold mb-4">More from {pub.title}</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            {related.map((r) => (
              <Link
                key={r.slug}
                href={`/p/${pub.slug}/${r.slug}`}
                className="gf-card overflow-hidden flex group hover:shadow-md transition-shadow"
              >
                {r.coverImageUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={sizedUpload(r.coverImageUrl, 320)} alt="" loading="lazy" decoding="async" className="w-24 shrink-0 object-cover" />
                )}
                <div className="p-3 min-w-0">
                  <h3 className="gf-serif font-bold leading-snug line-clamp-2">
                    {r.locked && (
                      <span title="Paid post" aria-label="Paid post" className="mr-1">
                        <Emoji e="🔒" />
                      </span>
                    )}
                    {r.title}
                  </h3>
                  {r.publishedAt && (
                    <div className="text-xs text-[var(--gf-faint)] mt-1">
                      <LocalDate iso={r.publishedAt} />
                    </div>
                  )}
                </div>
              </Link>
            ))}
          </div>
          <Link href={`/p/${pub.slug}`} className="gf-link text-sm inline-block mt-4">
            View all in {pub.title} →
          </Link>
        </section>
      )}

      {elsewhere.length > 0 && (
        <section className="mt-12 border-t border-[var(--gf-border)] pt-8">
          <div className="flex items-baseline justify-between gap-3 mb-4">
            <h2 className="gf-serif text-xl font-bold">Elsewhere on Gnomestack</h2>
            <Link href="/posts" className="gf-link text-sm">
              Browse all posts →
            </Link>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {elsewhere.map((p) => (
              <PostCard key={p.postId} post={p} />
            ))}
          </div>
        </section>
      )}
    </article>
  );
}

/** A subscriber's currently-granting plan (tier level + billing interval) for this
 *  publication, for the paywall's "Current" marker and change-plan labels. */
async function viewerSubPlan(
  userId: string | undefined,
  publicationId: string,
): Promise<{ level: number; interval: "MONTHLY" | "WEEKLY" } | null> {
  if (!userId) return null;
  const sub = await prisma.subscription.findUnique({
    where: { publicationId_subscriberId: { publicationId, subscriberId: userId } },
    select: { status: true, interval: true, tier: { select: { level: true } } },
  });
  if (!sub) return null;
  return sub.status === "ACTIVE" || sub.status === "PAST_DUE"
    ? { level: sub.tier.level, interval: sub.interval as "MONTHLY" | "WEEKLY" }
    : null;
}

function authorName(a: { displayName: string | null; name: string | null; minecraftLink: { playerName: string } | null }): string {
  return a.displayName?.trim() || a.minecraftLink?.playerName || a.name?.trim() || "A gnome";
}

function authorCosmetics(a: { xp: number; nameColor: string | null; nameEffect: string | null; featuredBadge: string | null }): NameCosmetics {
  return toCosmetics(a);
}

function VisibilityBadge({ visibility, paywalled, nowFree }: { visibility: string; paywalled: boolean; nowFree?: boolean }) {
  if (visibility === "FREE" || nowFree) return <span className="gf-lock gf-lock-free">Free post</span>;
  if (paywalled) return <span className="gf-lock"><Emoji e="🔒" label="Paid" /> Paid post</span>;
  return <span className="gf-lock gf-lock-free">Paid · unlocked</span>;
}
