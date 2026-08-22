import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { Section, StatusPill, AdminEmpty } from "@/components/admin/ui";
import { ApprovalControls } from "./approval-controls";
import {
  RejectPublisherForm,
  SuspendPublisherForm,
  ReactivatePublisherForm,
  EditPublisherForm,
  ListedToggleForm,
  FirmChangeControls,
} from "./publisher-controls";

export const metadata = { title: "Ad publishers · GnomeBeacon" };
export const dynamic = "force-dynamic";

export default async function AdPublishersPage() {
  await requireArea("ads");
  const publishers = await prisma.publisher.findMany({
    orderBy: [{ status: "asc" }, { slug: "asc" }],
    include: { zones: { orderBy: { id: "asc" } } },
  });
  const pending = publishers.filter((p) => p.status === "PENDING");
  const rest = publishers.filter((p) => p.status !== "PENDING");

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm adm-dim">
        Self-serve applications land here as PENDING. Approve resolves the requested destination (the linked account the
        owner proved, or a firm) to a verified Treasury account. Override to any other account with a written
        justification.
      </p>

      {pending.length > 0 && (
        <Section title="Applications" bare>
          <div className="flex flex-col gap-3">
            {pending.map((p) => (
              <div
                key={p.id}
                className="adm-card flex flex-col gap-3 border-[color:var(--adm-warn)] p-4"
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="font-medium text-[color:var(--adm-text)]">
                    {p.name} <span className="font-mono text-xs adm-dim">{p.slug}</span>
                  </span>
                  <span className="text-xs adm-num adm-faint">
                    {p.appliedAt ? new Date(p.appliedAt).toISOString().slice(0, 10) : ""}
                  </span>
                </div>
                <div className="text-xs adm-dim">
                  Site:{" "}
                  {p.baseUrl ? (
                    <a href={p.baseUrl} target="_blank" rel="noreferrer" className="adm-link">
                      {p.baseUrl}
                    </a>
                  ) : (
                    "not given"
                  )}
                </div>
                {p.contactNote && <p className="text-xs adm-dim">Note: {p.contactNote}</p>}
                {p.reviewNote && <p className="text-xs adm-neg">{p.reviewNote}</p>}
                <div className="flex flex-wrap items-start gap-4">
                  <ApprovalControls
                    publisherId={p.id}
                    requested={p.pendingPayoutFirm ? `firm "${p.pendingPayoutFirm}"` : `linked player ${p.payoutRef}`}
                  />
                  <RejectPublisherForm publisherId={p.id} />
                </div>
              </div>
            ))}
          </div>
        </Section>
      )}

      <Section title="Registry" bare>
        {rest.length === 0 ? (
          <div className="adm-card">
            <AdminEmpty>No active publishers yet.</AdminEmpty>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {rest.map((p) => (
              <div key={p.id} className="adm-card flex flex-col gap-2 p-4">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-medium text-[color:var(--adm-text)]">
                    {p.name} <span className="font-mono text-xs adm-dim">{p.slug}</span>
                  </span>
                  <span className="flex items-center gap-2 text-xs adm-dim">
                    <Link href={`/publishers/${p.id}`} className="adm-link">
                      Owner dashboard
                    </Link>
                    {p.kind} · {p.revShareBps / 100}% share <StatusPill status={p.status} />
                  </span>
                </div>
                <div className="text-xs adm-dim">
                  Payout: {p.payoutKind} {p.payoutRef} (account {p.payoutAccountId || "not set"})
                  {p.payoutDelayHours > 0 && `, ${p.payoutDelayHours}h delay`}
                </div>
                {p.status !== "REJECTED" && <ListedToggleForm publisherId={p.id} listed={p.listedForCampaigns} />}
                {p.pendingPayoutFirm && <FirmChangeControls publisherId={p.id} firm={p.pendingPayoutFirm} />}
                {(p.status === "REJECTED" || p.status === "PAUSED") && p.reviewNote && (
                  <p className="text-xs adm-neg">
                    {p.status === "REJECTED" ? "Rejected" : "Paused"}: {p.reviewNote}
                  </p>
                )}
                {p.status === "ACTIVE" && <SuspendPublisherForm publisherId={p.id} />}
                {p.status === "PAUSED" && <ReactivatePublisherForm publisherId={p.id} />}
                {p.status !== "REJECTED" && (
                  <details>
                    <summary className="cursor-pointer text-xs adm-link">Edit</summary>
                    <div className="pt-2">
                      <EditPublisherForm
                        publisherId={p.id}
                        name={p.name}
                        baseUrl={p.baseUrl}
                        payoutDelayHours={p.payoutDelayHours}
                      />
                    </div>
                  </details>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {p.zones.map((z) => (
                    <span
                      key={z.id}
                      className="rounded border border-[color:var(--adm-border-2)] px-1.5 py-0.5 font-mono text-[10px] adm-dim"
                      title={`${z.width}x${z.height}`}
                    >
                      {z.id} ({z.width}x{z.height})
                      {z.status !== "ACTIVE" && ` ${z.status}`}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
