import Link from "next/link";
import type { CampaignCard as CampaignCardData } from "@/lib/campaigns";
import { CampaignCard } from "@/components/campaign-card";

/** A titled section + "See all" link + a responsive grid of campaign cards.
 *  Renders nothing when there are no campaigns (so empty rails just disappear). */
export function Rail({
  title,
  seeAllHref,
  campaigns,
}: {
  title: string;
  seeAllHref?: string;
  campaigns: CampaignCardData[];
}) {
  if (campaigns.length === 0) return null;
  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-2xl font-bold">{title}</h2>
        {seeAllHref && (
          <Link href={seeAllHref} className="gf-link text-sm whitespace-nowrap">
            See all →
          </Link>
        )}
      </div>
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {campaigns.map((c) => (
          <CampaignCard key={c.id} c={c} />
        ))}
      </div>
    </section>
  );
}
