import { clsx } from "clsx";
import { colorClass, effectClass } from "@/lib/cosmetics";
import { findBadge } from "@/lib/badges";
import { McHead } from "@/components/mc-head";

/**
 * Centralized rendering of a contributor's name with their equipped cosmetics
 * (color + effect), featured badge, and all-time top-3 medal. Used everywhere a
 * user name appears so the gamification visuals are consistent site-wide.
 *
 * Cosmetic ids passed here are already unlock-resolved (see resolveColor/
 * resolveEffect); pass null to render plain.
 */
export interface ContributorNameProps {
  name: string;
  color?: string | null;
  effect?: string | null;
  level?: number | null;
  featuredBadgeId?: string | null;
  rank?: number | null; // 1..3 -> medal; else nothing
  showLevel?: boolean;
  className?: string;
}

const MEDALS: Record<number, string> = { 1: "🥇", 2: "🥈", 3: "🥉" };

/**
 * Particle overlay for the Starfall effect (cosmetic id "glint"): four shooting
 * stars streaking down past the name plus six twinkling sparkles. Rendered as an
 * aria-hidden absolutely-positioned layer so it sits over the name without
 * touching its color. `<i>` = shooting stars, `<b>` = twinkles (distinct tags so
 * the CSS can target each set with :nth-of-type). Pure markup, no hooks, so it is
 * safe in both server and client components.
 */
export function StarfallLayer() {
  return (
    <span aria-hidden className="gf-starfall">
      <i />
      <i />
      <i />
      <i />
      <b />
      <b />
      <b />
      <b />
      <b />
      <b />
    </span>
  );
}

export function ContributorName({ name, color, effect, level, featuredBadgeId, rank, showLevel, className }: ContributorNameProps) {
  const badge = findBadge(featuredBadgeId);
  const medal = rank && rank >= 1 && rank <= 3 ? MEDALS[rank] : null;
  return (
    <span className={clsx("inline-flex items-center gap-1 min-w-0", className)}>
      <span
        data-text={name}
        className={clsx(effect ? "whitespace-nowrap" : "truncate", colorClass(color ?? null), effectClass(effect ?? null))}
      >
        {name}
        {effect === "glint" && <StarfallLayer />}
      </span>
      {badge && (
        <span className="shrink-0" title={badge.name} aria-label={badge.name}>
          {badge.icon}
        </span>
      )}
      {medal && (
        <span className="shrink-0" title={`#${rank} all-time contributor`} aria-label={`Rank ${rank} all-time`}>
          {medal}
        </span>
      )}
      {showLevel && level != null && <span className="gf-level-chip shrink-0">Lv {level}</span>}
    </span>
  );
}

/** Avatar (with a top-3 rank ring) + ContributorName. */
export function ContributorTag({ uuid, size = 28, ...rest }: ContributorNameProps & { uuid?: string | null; size?: number }) {
  const ranked = rest.rank && rest.rank >= 1 && rest.rank <= 3;
  return (
    <span className="inline-flex items-center gap-2 min-w-0">
      <span className={clsx("shrink-0 inline-flex rounded", ranked ? `gf-rank-ring gf-rank-${rest.rank}` : "")}>
        <McHead uuid={uuid} name={rest.name} size={size} />
      </span>
      <ContributorName {...rest} />
    </span>
  );
}
