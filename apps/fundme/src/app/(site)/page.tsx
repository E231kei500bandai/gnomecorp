import Link from "next/link";
import {
  listCampaigns,
  featuredCampaigns,
  recentActivity,
  categoryCounts,
  type CampaignCard as CampaignCardData,
  type CampaignSort,
} from "@/lib/campaigns";
import { getPlatformStats } from "@/lib/stats";
import { CAMPAIGN_CATEGORIES } from "@/lib/validation";
import { getCurrentUser } from "@/lib/auth";
import { getGovReliefSummary, GOV_RELIEF_BLURB } from "@/lib/gov-relief";
import { GovReliefCard } from "@/components/home/gov-relief-card";
import { CampaignCard } from "@/components/campaign-card";
import { AutoSubmitSelect } from "@/components/auto-submit-select";
import { Spotlight } from "@/components/home/spotlight";
import { StatBar } from "@/components/home/stat-bar";
import { Rail } from "@/components/home/rail";
import { ActivityFeed } from "@/components/home/activity-feed";
import { TrustRibbon } from "@/components/home/trust-ribbon";
import { HowItWorks } from "@/components/home/how-it-works";
import { CategoryNav } from "@/components/home/category-nav";

const SORTS: CampaignSort[] = ["trending", "newest", "most-raised"];
const SORT_OPTIONS = [
  { value: "trending", label: "Trending" },
  { value: "newest", label: "Newest" },
  { value: "most-raised", label: "Most raised" },
];

/** Home = the discovery surface. With no filter it's a curated landing (hero
 *  spotlight, momentum, rails, activity, categories, creator track); once the
 *  visitor searches / picks a category or sort it becomes a results grid. */
export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ category?: string; q?: string; sort?: string }>;
}) {
  const sp = await searchParams;
  const category = (CAMPAIGN_CATEGORIES as readonly string[]).includes(sp.category ?? "") ? sp.category : undefined;
  const q = sp.q?.trim() || undefined;
  const sortParam = (SORTS as string[]).includes(sp.sort ?? "") ? (sp.sort as CampaignSort) : undefined;

  if (!q && !category && !sortParam) return <Landing />;

  const sort = sortParam ?? "trending";
  const campaigns = await listCampaigns({ category, q, sort, take: 60 });
  const heading = q
    ? `Results for "${q}"`
    : category
      ? `${category} campaigns`
      : sort === "newest"
        ? "Recently launched"
        : sort === "most-raised"
          ? "Most raised"
          : "Trending campaigns";

  return (
    <div className="max-w-6xl mx-auto px-4 py-8 space-y-6">
      <form action="/" method="get" className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="sort" value={sort} />
        {category && <input type="hidden" name="category" value={category} />}
        <input
          name="q"
          defaultValue={q}
          placeholder="Search campaigns..."
          aria-label="Search campaigns"
          className="gf-input flex-1 min-w-[14rem] max-w-md"
          autoComplete="off"
        />
        <button type="submit" className="gf-btn gf-btn-primary">
          Search
        </button>
        <Link href="/start" className="gf-btn">
          Start a campaign
        </Link>
      </form>

      <div className="flex flex-wrap gap-2">
        <CategoryChip active={!category} href="/" label="All" />
        {CAMPAIGN_CATEGORIES.map((c) => (
          <CategoryChip key={c} active={category === c} href={`/?category=${encodeURIComponent(c)}`} label={c} />
        ))}
      </div>

      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-2xl font-bold">
          {heading} <span className="text-[var(--gf-faint)] text-lg font-semibold tabular-nums">({campaigns.length})</span>
        </h1>
        <form action="/" method="get" className="flex items-center gap-2">
          {category && <input type="hidden" name="category" value={category} />}
          {q && <input type="hidden" name="q" value={q} />}
          <span className="text-sm text-[var(--gf-muted)]">Sort</span>
          <AutoSubmitSelect name="sort" defaultValue={sort} options={SORT_OPTIONS} className="gf-input max-w-[11rem]" aria-label="Sort campaigns" />
        </form>
      </div>

      {campaigns.length === 0 ? (
        <div className="gf-card p-10 text-center text-[var(--gf-muted)]">
          No campaigns match that filter.{" "}
          <Link href="/" className="gf-link">
            Clear filters
          </Link>
        </div>
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {campaigns.map((c) => (
            <CampaignCard key={c.id} c={c} />
          ))}
        </div>
      )}
    </div>
  );
}

async function Landing() {
  const [stats, featured, trending, newest, activity, counts, govRelief, user] = await Promise.all([
    getPlatformStats(),
    featuredCampaigns(6),
    listCampaigns({ sort: "trending", take: 8 }),
    listCampaigns({ sort: "newest", take: 8 }),
    recentActivity(8),
    categoryCounts(),
    getGovReliefSummary(),
    getCurrentUser(),
  ]);

  const spotlight: CampaignCardData | null = featured[0] ?? trending[0] ?? null;
  const spotId = spotlight?.id;
  const without = (list: CampaignCardData[]) => (spotId ? list.filter((c) => c.id !== spotId) : list);
  const picks = featured.length ? without(featured).slice(0, 6) : [];
  const trendingRail = without(trending).slice(0, 6);
  const newestRail = without(newest).slice(0, 6);

  return (
    <div>
      {govRelief.active && (
        <div className="max-w-6xl mx-auto px-4 pt-6">
          <GovReliefCard summary={govRelief} blurb={GOV_RELIEF_BLURB} authed={!!user} signinHref="/signin" />
        </div>
      )}
      <section className="bg-[var(--gf-surface)] border-b border-[var(--gf-border)]">
        <div className="max-w-6xl mx-auto px-4 py-8 sm:py-10 space-y-6">
          <div className={spotlight ? "grid lg:grid-cols-[2fr_1fr] gap-6 items-stretch" : ""}>
            {spotlight && <Spotlight c={spotlight} />}
            <div className="gf-card p-6 flex flex-col justify-center gap-4">
              <div>
                <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight leading-tight">
                  Fund what matters on <span className="text-[var(--gf-primary)]">DemocracyCraft</span>
                </h1>
                <p className="text-[var(--gf-muted)] mt-2">
                  Back a campaign, or raise server money for your own build, business, event, or cause. Keep 100%, no fees.
                </p>
              </div>
              <div className="flex flex-col gap-2">
                <Link href="/start" className="gf-btn gf-btn-primary w-full text-center">
                  Start a campaign
                </Link>
                <form action="/" method="get" className="flex gap-2">
                  <input
                    name="q"
                    placeholder="Search campaigns..."
                    aria-label="Search campaigns"
                    className="gf-input flex-1 min-w-0"
                    autoComplete="off"
                  />
                  <button type="submit" className="gf-btn">
                    Search
                  </button>
                </form>
              </div>
            </div>
          </div>
          <TrustRibbon />
        </div>
      </section>

      <div className="max-w-6xl mx-auto px-4 py-8 space-y-12">
        <StatBar stats={stats} />
        <Rail title="Featured picks" campaigns={picks} />
        <Rail title="Trending now" seeAllHref="/?sort=trending" campaigns={trendingRail} />
        <Rail title="Just launched" seeAllHref="/?sort=newest" campaigns={newestRail} />
        <ActivityFeed items={activity} />
        <CategoryNav counts={counts} />
        <HowItWorks />
      </div>
    </div>
  );
}

function CategoryChip({ active, href, label }: { active: boolean; href: string; label: string }) {
  return (
    <Link href={href} className={`gf-badge ${active ? "gf-badge-primary" : ""}`}>
      {label}
    </Link>
  );
}
