import Link from "next/link";
import { coverImageStyle, sizedUpload } from "@/lib/cover";
import { formatMoney } from "@/lib/money";
import { AuthorName } from "@/components/author-name";
import { AiSlopBadge } from "@/components/ai-slop-badge";
import { CoverImage } from "@/components/cover-image";
import { Emoji } from "@/components/emoji";
import type { PublicationCard as PublicationCardData } from "@/lib/publications";

/** A publication in a grid: cover/logo, title, one-line description, price + reach. */
export function PublicationCard({ pub }: { pub: PublicationCardData }) {
  return (
    <Link
      href={`/p/${pub.slug}`}
      className="gf-card overflow-hidden flex flex-col group transition-shadow hover:shadow-lg"
    >
      <div className="aspect-[16/9] bg-[var(--gf-surface-2)] overflow-hidden relative">
        {pub.coverImageUrl ? (
          <CoverImage
            src={pub.coverImageUrl}
            width={640}
            style={coverImageStyle(pub.coverPos)}
            className="w-full h-full object-cover transition-transform group-hover:scale-105"
            fallbackClassName="w-full h-full flex items-center justify-center text-5xl opacity-30"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-5xl opacity-30"><Emoji e="🍄" /></div>
        )}
        {pub.featured && <span className="gf-badge gf-badge-gold absolute top-2 left-2">★ Featured</span>}
      </div>
      <div className="p-4 flex flex-col gap-2 flex-1">
        <div className="flex items-start gap-3">
          {pub.logoUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={sizedUpload(pub.logoUrl, 320)}
              alt=""
              loading="lazy"
              decoding="async"
              className="relative z-10 w-10 h-10 rounded-lg object-cover border border-[var(--gf-border)] shrink-0 -mt-8 bg-[var(--gf-surface)] shadow-sm"
            />
          )}
          <span className="gf-badge self-start">{pub.category}</span>
          {pub.aiFlagged && <AiSlopBadge className="self-start" />}
        </div>
        <h3 className="gf-serif font-bold text-lg leading-snug line-clamp-2">{pub.title}</h3>
        <p className="text-sm text-[var(--gf-muted)] line-clamp-2 flex-1">{pub.description}</p>
        <div className="flex items-center justify-between gap-2 text-sm mt-1">
          {pub.priceFrom ? (
            <span className="font-semibold text-[var(--gf-text)] tabular-nums">
              from ${formatMoney(pub.priceFrom)}
              <span className="font-normal text-[var(--gf-muted)]">/mo</span>
            </span>
          ) : pub.hasPaidOptions ? (
            <span className="font-semibold text-[var(--gf-text)]">Paid</span>
          ) : (
            <span className="font-semibold text-[var(--gf-primary-dark)]">Free</span>
          )}
          <span className="text-[var(--gf-faint)] tabular-nums">
            {pub.subscriberCount.toLocaleString()} subscriber{pub.subscriberCount === 1 ? "" : "s"}
          </span>
        </div>
        <div className="text-xs text-[var(--gf-faint)] tabular-nums">
          {pub.followerCount.toLocaleString()} follower{pub.followerCount === 1 ? "" : "s"} · {pub.postCount.toLocaleString()} post{pub.postCount === 1 ? "" : "s"}
        </div>
        <div className="text-xs text-[var(--gf-faint)] truncate">
          by <AuthorName name={pub.ownerName} cosmetics={pub.ownerCosmetics} className="align-middle" />
        </div>
      </div>
    </Link>
  );
}
