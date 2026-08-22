import { clsx } from "clsx";
import { colorClass, effectClass } from "@/lib/cosmetics";
import { findBadge } from "@/lib/badges";
import { McHead } from "@/components/mc-head";
import { Emoji } from "@/components/emoji";
import type { NameCosmetics } from "@/lib/name-style";

/**
 * Renders a writer/reader name with their equipped cosmetics (level-gated color
 * + effect) and optional featured badge + top-supporter marker. Used everywhere
 * a name appears on the reading site so the styling stays consistent. Replaces
 * the crowdfunding-era ContributorName.
 *
 * Cosmetic ids are already unlock-resolved by toCosmetics(); pass null to render
 * plain. Accepts a NameCosmetics bundle for convenience.
 */
export interface AuthorNameProps {
  name: string;
  cosmetics?: NameCosmetics | null;
  /** Marks an all-time top supporter of this publication (1..3 -> medal). */
  rank?: number | null;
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

export function AuthorName({ name, cosmetics, rank, showLevel, className }: AuthorNameProps) {
  const color = cosmetics?.color ?? null;
  const effect = cosmetics?.effect ?? null;
  const level = cosmetics?.level ?? null;
  const badge = findBadge(cosmetics?.featuredBadgeId);
  const medal = rank && rank >= 1 && rank <= 3 ? MEDALS[rank] : null;
  return (
    <span className={clsx("inline-flex items-center gap-1 min-w-0", className)}>
      <span
        data-text={name}
        className={clsx(effect ? "whitespace-nowrap" : "truncate", colorClass(color), effectClass(effect))}
      >
        {name}
        {effect === "glint" && <StarfallLayer />}
      </span>
      {badge && (
        <span className="shrink-0" title={badge.name} aria-label={badge.name}>
          <Emoji e={badge.icon} />
        </span>
      )}
      {medal && (
        <span className="shrink-0" title={`#${rank} top supporter`} aria-label={`Rank ${rank} supporter`}>
          <Emoji e={medal} />
        </span>
      )}
      {showLevel && level != null && <span className="gf-level-chip shrink-0">Lv {level}</span>}
    </span>
  );
}

/** Player head (with optional top-supporter ring) + AuthorName. */
export function AuthorTag({
  uuid,
  size = 28,
  ...rest
}: AuthorNameProps & { uuid?: string | null; size?: number }) {
  const ranked = rest.rank != null && rest.rank >= 1 && rest.rank <= 3;
  return (
    <span className="inline-flex items-center gap-2 min-w-0">
      <span className={clsx("shrink-0 inline-flex rounded", ranked ? `gf-rank-ring gf-rank-${rest.rank}` : "")}>
        <McHead uuid={uuid} name={rest.name} size={size} />
      </span>
      <AuthorName {...rest} />
    </span>
  );
}
