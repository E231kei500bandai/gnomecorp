import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { getCampaignForEdit } from "@/lib/campaigns";
import { EditCampaignForm } from "@/components/forms/edit-campaign-form";

export const metadata: Metadata = { title: "Edit campaign · GnomeFundMe" };

export default async function EditCampaignPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const user = await requireUser();
  const campaign = await getCampaignForEdit(slug, user.id);
  if (!campaign) notFound(); // missing, or not this user's campaign

  return (
    <div className="max-w-2xl mx-auto px-4 py-8 space-y-6">
      <div>
        <Link href="/dashboard" className="gf-link text-sm">
          ← Back to dashboard
        </Link>
        <h1 className="text-3xl font-extrabold mt-2">Edit campaign</h1>
        <p className="text-[var(--gf-muted)] mt-1">Update your campaign details. Changes go live right away.</p>
      </div>
      <EditCampaignForm campaign={campaign} />
    </div>
  );
}
