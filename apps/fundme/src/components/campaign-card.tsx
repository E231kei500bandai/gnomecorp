import Link from "next/link";
import { clsx } from "clsx";
import type { CampaignCard as CampaignCardData } from "@/lib/campaigns";
import { coverImageStyle } from "@/lib/cover";
import { colorClass, effectClass } from "@/lib/cosmetics";
import { formatMoney } from "@/lib/money";
import { ProgressBar } from "@/components/progress-bar";
import { CoverImage } from "@/components/cover-image";

const DAY_MS = 86_400_000;

export function CampaignCard({ c }: { c: CampaignCardData }) {
  // Most campaigns are open-ended (no goal, no deadline) on the keep-what-you-raise
  // model, so the card leads with "$raised + N backers" and only layers on a
  // progress bar / days-left when those are actually set.
  const showProgress = c.pct !== null;
  const isNew = Date.now() - Date.parse(c.createdAt) < 7 * DAY_MS;
  const daysLeft = c.deadline ? Math.ceil((Date.parse(c.deadline) - Date.now()) / DAY_MS) : null;

  return (
    <Link
      href={`/c/${c.slug}`}
      className="gf-card overflow-hidden flex flex-col group transition-shadow hover:shadow-lg"
    >
      <div className="aspect-[16/9] bg-[var(--gf-surface-2)] overflow-hidden relative">
        {c.coverImageUrl ? (
          <CoverImage
            src={c.coverImageUrl}
            width={640}
            style={coverImageStyle(c.coverPos)}
            className="w-full h-full object-cover transition-transform group-hover:scale-105"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-5xl opacity-40">🍄</div>
        )}
        <div className="absolute top-2 left-2 flex flex-wrap gap-1">
          {c.featured && <span className="gf-badge gf-badge-gold">★ Featured</span>}
          {isNew && !c.featured && <span className="gf-badge gf-badge-primary">New</span>}
        </div>
      </div>
      <div className="p-4 flex flex-col gap-2 flex-1">
        <span className="gf-badge self-start">{c.category}</span>
        <h3 className="font-bold leading-snug line-clamp-2">{c.title}</h3>
        <p className="text-sm text-[var(--gf-muted)] line-clamp-2 flex-1">{c.summary}</p>
        <div className="mt-1 space-y-1.5">
          {showProgress && <ProgressBar pct={c.pct} />}
          <div className="flex items-baseline justify-between gap-2 text-sm">
            <span className="font-bold text-[var(--gf-primary-dark)] tabular-nums">
              ${formatMoney(c.raisedGross)} <span className="text-xs font-normal text-[var(--gf-faint)]">raised</span>
            </span>
            {showProgress && c.goalAmount && (
              <span className="text-[var(--gf-muted)] tabular-nums">
                {c.pct}% of ${formatMoney(c.goalAmount)}
              </span>
            )}
          </div>
          <div className="flex items-center justify-between text-xs text-[var(--gf-faint)]">
            <span className="tabular-nums">
              {c.contributorCount} {c.contributorCount === 1 ? "backer" : "backers"}
            </span>
            {daysLeft !== null && daysLeft > 0 && (
              <span className="tabular-nums">
                {daysLeft} {daysLeft === 1 ? "day" : "days"} left
              </span>
            )}
          </div>
        </div>
        <div className="text-xs text-[var(--gf-faint)] truncate">
          by{" "}
          <span className={clsx(colorClass(c.ownerCosmetics.color), effectClass(c.ownerCosmetics.effect))}>
            {c.ownerName}
          </span>
        </div>
      </div>
    </Link>
  );
}
