import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getAdminAwards, AWARD_ADMIN_STATUSES } from "@/lib/admin/awards";
import { Emoji } from "@/components/emoji";
import { LocalDate } from "@/components/local-date";
import { RemoveAwardForm } from "@/components/admin/forms";

export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<string, string> = { live: "Live", removed: "Removed", all: "All" };

export default async function AdminAwardsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string; page?: string }>;
}) {
  const me = await requireArea("media");
  const canWrite = can(me.role, "media", "write");
  const sp = await searchParams;
  const status = (AWARD_ADMIN_STATUSES as readonly string[]).includes(sp.status ?? "") ? (sp.status as string) : "live";
  const q = sp.q?.trim() || undefined;
  const page = Number(sp.page ?? "1") || 1;
  const { rows, total, totalPages } = await getAdminAwards({ status, q, page });

  const qs = (patch: Record<string, string | number | undefined>) => {
    const params = new URLSearchParams();
    const merged = { status, q, ...patch };
    for (const [k, v] of Object.entries(merged)) if (v != null && v !== "") params.set(k, String(v));
    return `/admin/awards?${params.toString()}`;
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Awards</h1>
        <p className="adm-faint mt-1 text-xs">
          Reader awards (tips) on posts. Removing one hides it and its message from the post. The money already went to
          the author and is not refunded by removal.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          {(AWARD_ADMIN_STATUSES as readonly string[]).map((s) => (
            <Link
              key={s}
              href={qs({ status: s, page: undefined })}
              className={s === status ? "adm-btn adm-btn-primary" : "adm-btn"}
            >
              {STATUS_LABEL[s]}
            </Link>
          ))}
        </div>
        <form action="/admin/awards" className="flex items-center gap-2">
          <input type="hidden" name="status" value={status} />
          <input name="q" defaultValue={q ?? ""} placeholder="Search message or post" className="adm-input w-56 text-xs" />
          <button type="submit" className="adm-btn">
            Search
          </button>
        </form>
      </div>

      <p className="adm-faint text-xs">{total.toLocaleString()} award{total === 1 ? "" : "s"}</p>

      {rows.length === 0 ? (
        <div className="adm-card p-6 text-center text-sm adm-faint">No awards here.</div>
      ) : (
        <div className="adm-card divide-y divide-[var(--adm-border)]">
          {rows.map((r) => (
            <div key={r.id} className="flex items-start gap-3 p-3">
              <span className="text-2xl leading-none">
                <Emoji e={r.emoji} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                  <span className="font-semibold tabular-nums">${r.amount}</span>
                  <span className="adm-faint">from</span>
                  <span className="font-medium">{r.from}</span>
                  {r.isPrivate && <span className="adm-faint text-[0.7rem]">(private)</span>}
                  {r.removed && <span className="adm-neg text-[0.7rem]">removed</span>}
                </div>
                <div className="adm-faint text-xs">
                  <Link href={r.postHref} className="adm-link" target="_blank" rel="noopener noreferrer">
                    {r.postTitle}
                  </Link>{" "}
                  · <LocalDate iso={r.at} />
                </div>
                {r.message && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{r.message}</p>}
              </div>
              {canWrite && !r.removed && (
                <div className="shrink-0">
                  <RemoveAwardForm awardId={r.id} />
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-between text-xs">
          <span className="adm-faint">
            Page {page} of {totalPages}
          </span>
          <div className="flex gap-2">
            {page > 1 && (
              <Link href={qs({ page: page - 1 })} className="adm-btn">
                Previous
              </Link>
            )}
            {page < totalPages && (
              <Link href={qs({ page: page + 1 })} className="adm-btn">
                Next
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
