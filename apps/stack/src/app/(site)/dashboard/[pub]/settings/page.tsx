import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { getPublicationForEdit, getMyPublications, getPublicationMembers } from "@/lib/publications";
import { toggleMonetizationAction, setPaidCommentsOnlyAction } from "@/lib/actions/publications";
import { EditPublicationForm } from "@/components/forms/edit-publication-form";
import { TierForm } from "@/components/forms/tier-form";
import { PassOptionForm } from "@/components/forms/pass-option-form";
import { DistributionForm } from "@/components/forms/distribution-form";
import { MemberManager } from "@/components/forms/member-manager";
import { PublicationOwnerControls } from "@/components/forms/publication-owner-controls";
import { SubmitButton } from "@/components/submit-button";
import { PubDashShell } from "@/components/dashboard/pub-shell";

export async function generateMetadata({ params }: { params: Promise<{ pub: string }> }): Promise<Metadata> {
  const { pub } = await params;
  return { title: `Settings · ${pub}` };
}

/** Set-once configuration: identity (formerly stranded at /p/[pub]/edit),
 *  monetization, comments, distribution, team, and the pause/archive controls. */
export default async function PublicationSettingsPage({ params }: { params: Promise<{ pub: string }> }) {
  const { pub } = await params;
  const user = await requireUser();
  const edit = await getPublicationForEdit(pub, user.id);
  if (!edit) notFound();

  const [mine, members] = await Promise.all([getMyPublications(user.id), getPublicationMembers(edit.id)]);
  const data = mine.find((p) => p.id === edit.id);
  if (!data) notFound();

  return (
    <PubDashShell
      slug={edit.slug}
      title={data.title}
      status={edit.status}
      subscriberCount={data.subscriberCount}
      followerCount={data.followerCount}
      publishedCount={data.postCount}
      active="settings"
    >
      {/* Identity */}
      <section id="identity" className="space-y-3 scroll-mt-20">
        <div>
          <h2 className="font-bold text-lg">Publication details</h2>
          <p className="text-sm text-[var(--gf-muted)]">Title, description, category, and artwork.</p>
        </div>
        <div className="gf-card p-5">
          <EditPublicationForm publication={edit} />
        </div>
      </section>

      {/* Monetization */}
      <section id="monetization" className="space-y-4 scroll-mt-20">
        <div>
          <h2 className="font-bold text-lg">Monetization</h2>
          <p className="text-sm text-[var(--gf-muted)]">
            {monetizationSummary(edit.subscriptionsEnabled, edit.passesEnabled, edit.perPostEnabled)} Current subscribers
            and pass holders keep their access either way.
          </p>
        </div>

        <MonetizationCard
          publicationId={edit.id}
          field="subscriptionsEnabled"
          on={edit.subscriptionsEnabled}
          title="Subscription tiers"
          desc="Recurring access, billed weekly or monthly. Add one or more named tiers."
        >
          <TierForm publicationId={edit.id} tiers={data.tiers} />
        </MonetizationCard>

        <MonetizationCard
          publicationId={edit.id}
          field="passesEnabled"
          on={edit.passesEnabled}
          title="Prepaid passes"
          desc="A one-time purchase that grants full access for a set number of days."
        >
          <PassOptionForm publicationId={edit.id} passes={data.passOptions} />
        </MonetizationCard>

        <MonetizationCard
          publicationId={edit.id}
          field="perPostEnabled"
          on={edit.perPostEnabled}
          title="Per-post unlocks"
          desc="Let readers buy a single paid post without subscribing."
        >
          <p className="text-sm text-[var(--gf-muted)]">
            Set an unlock price on a post when you write or edit it, and readers can buy just that post.
          </p>
        </MonetizationCard>

        <div className="gf-card p-5 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="font-semibold">Comments</h3>
            <p className="text-sm text-[var(--gf-muted)]">
              {edit.paidCommentsOnly ? "Paid readers and the team can comment." : "Any signed-in reader can comment."}
            </p>
          </div>
          <form action={setPaidCommentsOnlyAction} className="shrink-0">
            <input type="hidden" name="publicationId" value={edit.id} />
            <input type="hidden" name="enabled" value={(!edit.paidCommentsOnly).toString()} />
            <SubmitButton variant={edit.paidCommentsOnly ? "primary" : "plain"} className="text-xs! px-3! py-1!">
              {edit.paidCommentsOnly ? "Paid readers" : "Everyone"}
            </SubmitButton>
          </form>
        </div>
      </section>

      {/* Distribution */}
      <section id="distribution" className="space-y-4 scroll-mt-20">
        <div>
          <h2 className="font-bold text-lg">Distribution</h2>
          <p className="text-sm text-[var(--gf-muted)]">Announce new posts to a Discord channel.</p>
        </div>
        <div className="gf-card p-5">
          <DistributionForm publicationId={edit.id} webhookUrl={edit.discordWebhookUrl} />
        </div>
      </section>

      {/* Team & revenue sharing */}
      <section id="team" className="space-y-4 scroll-mt-20">
        <div>
          <h2 className="font-bold text-lg">Team &amp; revenue</h2>
          <p className="text-sm text-[var(--gf-muted)]">
            Invite co-owners and authors and set each collaborator&apos;s share of net income; you keep whatever
            isn&apos;t allocated. Authors submit posts for review. Co-owners publish and manage directly.
          </p>
        </div>
        <MemberManager publicationId={edit.id} members={members} viewerId={user.id} />
      </section>

      {/* Pause / archive */}
      <section className="space-y-3">
        <h2 className="font-bold text-lg">Publication status</h2>
        <div className="gf-card p-5">
          <PublicationOwnerControls publicationId={edit.id} status={edit.status} />
        </div>
      </section>
    </PubDashShell>
  );
}

function monetizationSummary(subs: boolean, passes: boolean, perPost: boolean): string {
  const on = [subs && "subscriptions", passes && "passes", perPost && "per-post unlocks"].filter(Boolean);
  if (on.length === 0) return "No paid options are enabled.";
  return `Offering ${on.join(", ")}.`;
}

function MonetizationCard({
  publicationId,
  field,
  on,
  title,
  desc,
  children,
}: {
  publicationId: string;
  field: string;
  on: boolean;
  title: string;
  desc: string;
  children: React.ReactNode;
}) {
  return (
    <div className="gf-card p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-semibold">{title}</h3>
          <p className="text-sm text-[var(--gf-muted)]">{desc}</p>
        </div>
        <form action={toggleMonetizationAction} className="shrink-0">
          <input type="hidden" name="publicationId" value={publicationId} />
          <input type="hidden" name="field" value={field} />
          <input type="hidden" name="enabled" value={(!on).toString()} />
          <SubmitButton variant={on ? "primary" : "plain"} className="text-xs! px-3! py-1!">
            {on ? "On" : "Off"}
          </SubmitButton>
        </form>
      </div>
      {on && <div className="border-t border-[var(--gf-border)] pt-4">{children}</div>}
    </div>
  );
}
