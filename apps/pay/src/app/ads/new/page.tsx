import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { env } from "@/lib/env";
import { fromMoneyString } from "@/lib/money";
import { prisma } from "@/lib/db";
import { getOrCreateAdAccount, getAccountFunding } from "@/lib/ads/accounts";
import { getBidLandscape } from "@/lib/ads/landscape";
import { PageShell, PageHeader, BackLink } from "@/components/ui";
import { describePlacements } from "@/lib/ads/placements";
import { CampaignBuilder, type ZoneUnit } from "./campaign-builder";

export const metadata = { title: "New campaign · GnomeBeacon" };
export const dynamic = "force-dynamic";

/** The current user's credit free to commit to a new campaign. "0.00" if unlinked. */
async function currentAvailable(userId: string): Promise<string> {
  const me = await prisma.user.findUnique({ where: { id: userId }, select: { discordId: true } });
  const identity = me?.discordId ? await prisma.identity.findUnique({ where: { discordId: me.discordId } }) : null;
  if (!identity) return "0.00";
  const account = await getOrCreateAdAccount(identity.id);
  return (await getAccountFunding(account.id)).available.toFixed(2);
}

export default async function NewCampaignPage({
  searchParams,
}: {
  searchParams: Promise<{ pub?: string }>;
}) {
  const user = await requireUser();
  const { pub } = await searchParams;

  const publisher = pub
    ? await prisma.publisher.findFirst({ where: { slug: pub, status: "ACTIVE", listedForCampaigns: true }, select: { id: true, slug: true, name: true } })
    : null;

  // No site chosen (or unknown): show the "advertise on" front door.
  if (!publisher) {
    const sites = await prisma.publisher.findMany({
      where: { status: "ACTIVE", listedForCampaigns: true },
      orderBy: { name: "asc" },
      select: {
        slug: true,
        name: true,
        zones: {
          where: { status: "ACTIVE" },
          orderBy: { placement: "asc" },
          select: { placement: true, width: true, height: true, name: true },
        },
      },
    });
    return (
      <PageShell width="office">
        <BackLink href="/ads">Campaigns</BackLink>
        <PageHeader
          title="Where do you want to advertise?"
        />
        <div className="grid gap-3 sm:grid-cols-2">
          {sites.map((s) => (
            <Link
              key={s.slug}
              href={`/ads/new?pub=${s.slug}`}
              className="gf-card group p-5 transition-colors hover:border-[color:var(--gf-primary)]"
            >
              <div className="text-lg font-semibold">Advertise on {s.name}</div>
              <div className="mt-1 text-sm text-[color:var(--gf-muted)]">
                {describePlacements(s.zones)}
              </div>
              <div className="mt-3 text-sm text-[color:var(--gf-primary)] group-hover:underline">Start →</div>
            </Link>
          ))}
        </div>
      </PageShell>
    );
  }

  const rows = await prisma.zone.findMany({
    where: { publisher: { slug: publisher.slug }, status: "ACTIVE" },
    orderBy: { placement: "asc" },
    select: { id: true, name: true, width: true, height: true },
  });
  const units: ZoneUnit[] = rows.map((z) => ({ id: z.id, name: z.name, width: z.width, height: z.height }));
  const minPrice = fromMoneyString(env.adsMinPrice()).toFixed(2);
  const available = await currentAvailable(user.id);
  const landscape = await getBidLandscape(publisher.id, units.map((u) => u.id));

  return (
    <PageShell width="wide">
      <BackLink href="/ads/new">Choose site</BackLink>
      <PageHeader
        title={`Advertise on ${publisher.name}`}
      />
      <CampaignBuilder publisher={publisher} units={units} minPrice={minPrice} available={available} landscape={landscape} />
    </PageShell>
  );
}
