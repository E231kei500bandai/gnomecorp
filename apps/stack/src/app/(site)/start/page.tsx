import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { CreatePublicationForm } from "@/components/forms/create-publication-form";
import { PageShell } from "@/components/page-shell";
import { PageHeader } from "@/components/page-header";

export const metadata = { title: "Start a publication" };

export default async function StartPage() {
  const user = await requireUser();
  const link = await prisma.minecraftLink.findUnique({ where: { userId: user.id }, select: { status: true } });
  const linked = link?.status === "ACTIVE";

  return (
    <PageShell width="reading" className="space-y-4">
      <PageHeader
        title="Start a publication"
        subtitle="Launch your newsletter on Gnomestack. Choose how to monetize, and change it any time."
      />

      {!linked ? (
        <div className="gf-card p-6 text-center space-y-3">
          <p className="text-[var(--gf-text)]">
            Link your Minecraft account before starting a publication.
          </p>
          <Link href="/link" className="gf-btn gf-btn-primary">
            Link Minecraft account
          </Link>
        </div>
      ) : (
        <div className="gf-card p-6">
          <CreatePublicationForm />
        </div>
      )}
    </PageShell>
  );
}
