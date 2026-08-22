import { prisma } from "@/lib/db";
import { getCampaignAccountId } from "@/lib/ledger";
import { money, toMoneyString } from "@/lib/money";

/**
 * The temporary "Government Relief" drive: one campaign per Redmont department, each
 * forwarding donations straight to that department's Treasury account (beneficiaryType
 * ACCOUNT + autoForward). Seeded idempotently (by slug) from an admin button or the
 * `seed:gov-relief` script. The home page shows them as ONE combined card (see
 * src/components/home/gov-relief-card.tsx), so the campaigns stay UNFEATURED and are
 * excluded from the normal discovery rails. Re-seeding refreshes the copy but
 * preserves the owner, the featured flag, and the status.
 */

export const GOV_RELIEF_SLUG_PREFIX = "gov-relief-";

export const GOV_RELIEF_BLURB =
  "The Government of Redmont is short on funds, to the point where departments are struggling to pay for staff and services and FISH. Any contributions are immediately forwarded to the relevant department firm account.";

export const GOV_RELIEF_DEPARTMENTS = [
  { key: "justice", dept: "Department of Justice", gov: "GovJustice", accountId: 29862 },
  { key: "commerce", dept: "Department of Commerce", gov: "GovCommerce", accountId: 75727 },
  { key: "public-affairs", dept: "Department of Public Affairs", gov: "GovEvents", accountId: 27739 },
  { key: "health", dept: "Department of Health", gov: "GovHealth", accountId: 91321 },
  { key: "interior", dept: "Department of the Interior", gov: "GovInterior", accountId: 3400 },
  { key: "education", dept: "Department of Education", gov: "GovEducation", accountId: 41234 },
] as const;

const DEPT_BY_SLUG = new Map(GOV_RELIEF_DEPARTMENTS.map((d) => [`${GOV_RELIEF_SLUG_PREFIX}${d.key}`, d]));

export async function seedGovReliefCampaigns(ownerId: string): Promise<{ created: number; updated: number }> {
  let created = 0;
  let updated = 0;
  for (const d of GOV_RELIEF_DEPARTMENTS) {
    const slug = `${GOV_RELIEF_SLUG_PREFIX}${d.key}`;
    const data = {
      ownerId,
      title: `Government Relief: ${d.dept}`,
      summary: `Help the ${d.dept} keep paying its staff. The full amount goes to the department, forwarded automatically.`,
      story: GOV_RELIEF_BLURB,
      category: "Emergency",
      beneficiaryType: "ACCOUNT" as const,
      payoutAccountId: BigInt(d.accountId),
      payoutName: `${d.gov} #${d.accountId}`,
      autoForward: true,
      status: "ACTIVE" as const,
      featured: false,
      goalAmount: null,
      deadline: null,
    };

    const existing = await prisma.campaign.findUnique({ where: { slug }, select: { id: true } });
    if (existing) {
      // Refresh editable content; preserve owner, featured, and status set after launch.
      const { ownerId: _ownerId, featured: _featured, status: _status, ...content } = data;
      void _ownerId;
      void _featured;
      void _status;
      await prisma.campaign.update({ where: { slug }, data: content });
      await getCampaignAccountId(existing.id);
      updated++;
    } else {
      await prisma.$transaction(async (tx) => {
        const c = await tx.campaign.create({ data: { slug, ...data }, select: { id: true } });
        await getCampaignAccountId(c.id, tx);
      });
      created++;
    }
  }
  return { created, updated };
}

export interface GovReliefDept {
  campaignId: string;
  slug: string;
  dept: string;
  accountId: number;
  raised: string; // formatted gross to this department
  backers: number;
}

export interface GovReliefDonation {
  backer: string; // display name, or "Someone" when given anonymously
  amount: string;
  dept: string; // short department label, e.g. "Justice"
}

export interface GovReliefSummary {
  departments: GovReliefDept[];
  totalRaised: string;
  recent: GovReliefDonation[]; // newest first, for the cycling ticker
  active: boolean; // there is at least one active department campaign to show
}

/** The combined view for the home-page card: every active Government Relief
 *  department campaign with what it has raised, ordered as listed above. */
export async function getGovReliefSummary(): Promise<GovReliefSummary> {
  const rows = await prisma.campaign.findMany({
    where: { status: "ACTIVE", beneficiaryType: "ACCOUNT", slug: { startsWith: GOV_RELIEF_SLUG_PREFIX } },
    select: { id: true, slug: true, raisedGross: true, contributorCount: true, payoutAccountId: true },
  });

  const departments: GovReliefDept[] = rows
    .map((r) => {
      const meta = DEPT_BY_SLUG.get(r.slug);
      return {
        campaignId: r.id,
        slug: r.slug,
        dept: meta?.dept ?? r.slug,
        accountId: r.payoutAccountId != null ? Number(r.payoutAccountId) : 0,
        raised: toMoneyString(money(r.raisedGross.toString())),
        backers: r.contributorCount,
        order: meta ? GOV_RELIEF_DEPARTMENTS.indexOf(meta) : 99,
      };
    })
    .sort((a, b) => a.order - b.order)
    .map(({ order: _order, ...d }) => {
      void _order;
      return d;
    });

  const totalRaised = departments.reduce((sum, d) => sum.plus(money(d.raised)), money("0"));

  // Recent gifts across the drive, for the cycling ticker (respects anonymity).
  const recentRows = await prisma.contribution.findMany({
    where: { refundedAt: null, campaign: { status: "ACTIVE", beneficiaryType: "ACCOUNT", slug: { startsWith: GOV_RELIEF_SLUG_PREFIX } } },
    orderBy: { createdAt: "desc" },
    take: 15,
    select: {
      gross: true,
      anonymous: true,
      campaign: { select: { slug: true } },
      contributor: { select: { name: true, minecraftLink: { select: { playerName: true } } } },
    },
  });
  const recent: GovReliefDonation[] = recentRows.map((r) => ({
    backer: r.anonymous
      ? "Someone"
      : r.contributor.minecraftLink?.playerName || r.contributor.name?.trim() || "A gnome",
    amount: toMoneyString(money(r.gross.toString())),
    dept: (DEPT_BY_SLUG.get(r.campaign.slug)?.dept ?? r.campaign.slug).replace("Department of ", ""),
  }));

  return { departments, totalRaised: toMoneyString(totalRaised), recent, active: departments.length > 0 };
}
