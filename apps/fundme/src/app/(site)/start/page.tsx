import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { CreateCampaignForm } from "@/components/forms/create-campaign-form";

export const metadata = { title: "Start a campaign · GnomeFundMe" };

export default async function StartPage() {
  const user = await requireUser();
  const link = await prisma.minecraftLink.findUnique({ where: { userId: user.id }, select: { status: true } });
  const linked = link?.status === "ACTIVE";

  return (
    <div className="max-w-2xl mx-auto px-4 py-8">
      <h1 className="text-3xl font-extrabold mb-1">Start a campaign</h1>
      <p className="text-[var(--gf-muted)] mb-6">Tell your story and start raising.</p>

      {!linked ? (
        <div className="gf-card p-6 text-center space-y-3">
          <p className="text-[var(--gf-text)]">
            Link your Minecraft account before starting a campaign. That&apos;s how we verify your identity and
            where your payouts go.
          </p>
          <Link href="/link" className="gf-btn gf-btn-primary">
            Link Minecraft account
          </Link>
        </div>
      ) : (
        <div className="gf-card p-6">
          <CreateCampaignForm />
        </div>
      )}
    </div>
  );
}
