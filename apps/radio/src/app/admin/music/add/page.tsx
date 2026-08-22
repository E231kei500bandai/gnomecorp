import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { isRenderPaused } from "@/lib/settings";
import { loadStation } from "@/lib/radio/station";
import { IngestUploader } from "@/components/admin/uploader";
import { AdminEmpty, Section, ago } from "@/components/admin/ui";
import { presignIngestUploadAction, registerAssetAction } from "../../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Add music" };

/**
 * Add music: drop the file, name it, watch it turn into "Ready for a listen".
 * The upload goes straight to the bucket and the processing happens in the
 * worker, so this page only ever reports; the refresh link re-reads the list.
 */

export default async function AddMusicPage() {
  const user = await requireArea("library");
  const ctx = await loadStation({});
  const canWrite = can(user.role, "library", "write");
  const now = Date.now();

  const [jobs, paused] = await Promise.all([
    prisma.audioJob.findMany({
      where: { kind: { in: ["RENDER", "RERENDER"] }, track: { stationId: ctx.station.id, kind: "MUSIC" } },
      orderBy: { createdAt: "desc" },
      take: 15,
      include: { track: { select: { id: true, title: true } } },
    }),
    isRenderPaused(),
  ]);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-3">
      <div className="py-1">
        <Link href="/admin/music" className="adm-link text-xs">
          Music
        </Link>
      </div>

      {paused && (
        <div className="adm-card adm-warn p-3 text-xs">
          Audio processing is paused in the engine room. New files will wait there.
        </div>
      )}

      {canWrite ? (
        <Section title="Add a song" bare>
          <div className="adm-card p-4">
            <IngestUploader
              presign={presignIngestUploadAction}
              register={registerAssetAction}
              kinds={["MUSIC"]}
              categories={ctx.categories.map((c) => ({ code: c.code, name: c.name }))}
            />
          </div>
        </Section>
      ) : (
        <div className="adm-card p-4 text-sm">Your login can listen but not add music.</div>
      )}

      <Section
        title="Just uploaded"
        action={
          <a href="/admin/music/add" className="adm-btn">
            Refresh
          </a>
        }
      >
        {jobs.length === 0 ? (
          <AdminEmpty>Nothing yet. Upload a file above.</AdminEmpty>
        ) : (
          <div className="px-4 py-1">
            {jobs.map((j) => {
              const done = j.state === "DONE";
              const failed = j.state === "FAILED" || j.state === "QUARANTINED";
              return (
                <div key={j.id} className="adm-readout">
                  <span className="min-w-0 truncate text-sm">
                    {done && j.track ? (
                      <Link href={`/admin/tracks/${j.track.id}`} className="adm-link">
                        {j.track.title}
                      </Link>
                    ) : (
                      (j.track?.title ?? j.sourceKey ?? "Upload")
                    )}
                  </span>
                  <span className="flex shrink-0 items-baseline gap-3 text-xs">
                    {failed ? (
                      <span className="adm-neg max-w-[22rem] truncate" title={j.error ?? ""}>
                        Failed: {j.error ?? "the file could not be processed"}
                      </span>
                    ) : done ? (
                      <span className="adm-pos">Ready for a listen</span>
                    ) : (
                      <span className="adm-dim">Processing...</span>
                    )}
                    <span className="adm-faint">{ago(now - j.createdAt.getTime())}</span>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </Section>
    </div>
  );
}
