import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { env } from "@/lib/env";
import { fromMoneyString } from "@/lib/money";
import { prisma } from "@/lib/db";
import { sizeKey } from "@/lib/ads/placements";
import { getAccountFunding } from "@/lib/ads/accounts";
import { getBidLandscape } from "@/lib/ads/landscape";
import { PageShell, PageHeader, BackLink } from "@/components/ui";
import { CampaignBuilder, type CampaignInitial, type ZoneUnit } from "../../new/campaign-builder";

export const metadata = { title: "Edit campaign · GnomeBeacon" };
export const dynamic = "force-dynamic";

export default async function EditCampaignPage({
  params,
}: {
  params: Promise<{ campaignId: string }>;
}) {
  const user = await requireUser();
  const { campaignId } = await params;

  const me = await prisma.user.findUnique({ where: { id: user.id }, select: { discordId: true } });
  const identity = me?.discordId
    ? await prisma.identity.findUnique({ where: { discordId: me.discordId } })
    : null;

  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    include: {
      account: true,
      publisher: { select: { slug: true, name: true } },
      creatives: { select: { id: true, width: true, height: true } },
    },
  });
  if (!campaign || !identity || campaign.account.identityId !== identity.id) notFound();
  // COMPLETED is terminal: editing could re-enter review and resurrect the campaign
  // (re-locking its budget), so the edit surface refuses it like the action does.
  if (campaign.status === "COMPLETED") redirect(`/ads/${campaign.id}`);

  const rows = await prisma.zone.findMany({
    where: { publisherId: campaign.publisherId, status: "ACTIVE" },
    orderBy: { placement: "asc" },
    select: { id: true, name: true, width: true, height: true },
  });
  const units: ZoneUnit[] = rows.map((z) => ({ id: z.id, name: z.name, width: z.width, height: z.height }));

  // Newest approved-or-pending banner per size wins as the "current" image.
  const banners: Record<string, string> = {};
  for (const c of campaign.creatives) {
    const k = sizeKey(c.width, c.height);
    if (!banners[k]) banners[k] = c.id;
  }

  const initial: CampaignInitial = {
    campaignId: campaign.id,
    status: campaign.status,
    name: campaign.name,
    landingUrl: campaign.landingUrl,
    zones: campaign.zones,
    countries: campaign.countries,
    daypart: campaign.daypartStart !== null && campaign.daypartEnd !== null,
    dpStart: campaign.daypartStart ?? 18,
    dpEnd: campaign.daypartEnd ?? 1,
    freqCap: campaign.freqCapDaily,
    maxBid: campaign.maxBid.toFixed(2),
    totalBudget: campaign.totalBudget.toFixed(2),
    dailyBudget: campaign.dailyBudget ? campaign.dailyBudget.toFixed(2) : "",
    startDate: campaign.startAt ? campaign.startAt.toISOString().slice(0, 10) : "",
    endDate: campaign.endAt ? campaign.endAt.toISOString().slice(0, 10) : "",
    banners,
  };
  const minPrice = fromMoneyString(env.adsMinPrice()).toFixed(2);
  // Available excludes this campaign's own current lock, so a budget change is
  // gauged against everything else the account has committed.
  const available = (await getAccountFunding(campaign.accountId, campaign.id)).available.toFixed(2);
  const landscape = await getBidLandscape(campaign.publisherId, units.map((u) => u.id), campaign.id);

  return (
    <PageShell width="wide">
      <BackLink href="/ads">Campaigns</BackLink>
      <PageHeader
        title="Edit campaign"
        subtitle={
          <>
            {campaign.name} on {campaign.publisher.name} is currently{" "}
            {campaign.status.replace("_", " ").toLowerCase()}.
          </>
        }
      />
      <CampaignBuilder publisher={campaign.publisher} units={units} minPrice={minPrice} available={available} initial={initial} landscape={landscape} />
    </PageShell>
  );
}
