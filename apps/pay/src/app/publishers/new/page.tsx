import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { getViewerIdentity } from "@/lib/ads/viewer";
import { PageShell, PageHeader, Card, BackLink } from "@/components/ui";
import { PublisherForm } from "./publisher-form";

export const metadata = { title: "Apply to become a publisher · GnomeBeacon" };
export const dynamic = "force-dynamic";

export default async function NewPublisherPage() {
  await requireUser();
  const identity = await getViewerIdentity();
  const linked = !!identity?.mcUuid;

  return (
    <PageShell width="reading">
      <BackLink href="/publishers">Publishers</BackLink>
      <PageHeader
        title="Apply to become a publisher"
      />

      {!linked ? (
        <Card>
          <p className="font-medium">Link a Minecraft account first.</p>
          <p className="mt-1 text-sm text-[color:var(--gf-muted)]">
            Publisher payouts are matched to your linked account, so you need one linked.
          </p>
          <Link href="/link?from=publishers" className="gf-btn gf-btn-primary gf-btn-sm mt-3">
            Link your account
          </Link>
        </Card>
      ) : (
        <PublisherForm mcName={identity?.mcName ?? "your linked account"} />
      )}
    </PageShell>
  );
}
