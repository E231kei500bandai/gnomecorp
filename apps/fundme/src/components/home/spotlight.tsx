import Link from "next/link";
import type { CampaignCard as CampaignCardData } from "@/lib/campaigns";
import { coverImageStyle } from "@/lib/cover";
import { formatMoney } from "@/lib/money";
import { ProgressBar } from "@/components/progress-bar";
import { CoverImage } from "@/components/cover-image";

/** The hero spotlight: one large campaign (top featured, else top trending). */
export function Spotlight({ c }: { c: CampaignCardData }) {
  const showProgress = c.pct !== null;
  return (
    <Link
      href={`/c/${c.slug}`}
      className="gf-card overflow-hidden grid md:grid-cols-2 group hover:shadow-lg transition-shadow"
    >
      <div className="aspect-[16/9] md:aspect-auto md:min-h-[19rem] bg-[var(--gf-surface-2)] overflow-hidden relative">
        {c.coverImageUrl ? (
          <CoverImage
            src={c.coverImageUrl}
            width={1280}
            eager
            style={coverImageStyle(c.coverPos)}
            className="w-full h-full object-cover transition-transform group-hover:scale-105"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-7xl opacity-40">🍄</div>
        )}
        <span className="gf-badge gf-badge-gold absolute top-3 left-3">★ Featured</span>
      </div>
      <div className="p-6 sm:p-8 flex flex-col gap-3 justify-center">
        <span className="gf-badge self-start">{c.category}</span>
        <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight leading-tight">{c.title}</h2>
        <p className="text-[var(--gf-muted)] line-clamp-3">{c.summary}</p>
        <div className="space-y-1.5 mt-1">
          {showProgress && <ProgressBar pct={c.pct} />}
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-xl font-bold text-[var(--gf-primary-dark)] tabular-nums">${formatMoney(c.raisedGross)}</span>
            <span className="text-sm text-[var(--gf-faint)]">
              raised
              {showProgress && c.goalAmount ? ` · ${c.pct}% of $${formatMoney(c.goalAmount)}` : ""}
              {" · "}
              {c.contributorCount} {c.contributorCount === 1 ? "backer" : "backers"}
            </span>
          </div>
        </div>
        <span className="gf-btn gf-btn-primary self-start mt-2">Back this campaign →</span>
      </div>
    </Link>
  );
}
