import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getMediaAdminList, COMMENT_MEDIA_KINDS, COMMENT_MEDIA_STATUSES } from "@/lib/admin/media";
import { MediaModerationGrid } from "@/components/admin/media-grid";

export const dynamic = "force-dynamic";

export default async function AdminCommentMediaPage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string; status?: string; q?: string; page?: string }>;
}) {
  const me = await requireArea("media");
  const canWrite = can(me.role, "media", "write");
  const sp = await searchParams;
  const kind = COMMENT_MEDIA_KINDS.includes(sp.kind ?? "") ? sp.kind : undefined;
  const status = COMMENT_MEDIA_STATUSES.includes(sp.status ?? "") ? (sp.status as string) : "live";
  const q = sp.q?.trim() || undefined;
  const page = Number(sp.page ?? "1") || 1;
  const { rows, total, totalPages } = await getMediaAdminList("comment", { kind, status, q, page });

  return (
    <MediaModerationGrid source="comment" rows={rows} total={total} page={page} totalPages={totalPages} query={{ q, kind, status }} canWrite={canWrite} />
  );
}
