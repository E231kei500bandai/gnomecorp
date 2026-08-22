import { requireArea } from "@/lib/auth";
import { getSiteSettings } from "@/lib/site-settings";
import { DEFAULT_SHUTDOWN_BG } from "@/lib/site-status";
import { SiteControlForm } from "@/components/admin/site-control-form";
import { PaymentsControlForm } from "@/components/admin/payments-control-form";
import { FeaturedMediaForm } from "@/components/admin/featured-media-form";

export const dynamic = "force-dynamic";

export default async function AdminSettingsPage() {
  await requireArea("settings");
  const s = await getSiteSettings();
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold">Site control</h1>
        <p className="adm-faint mt-1 text-xs">
          Two independent switches: a full shutdown (locks everyone out) and a payments pause (blocks Treasury
          cash-in/out only). Admins are never locked out of either.
        </p>
      </div>

      {s?.shutdown && (
        <div className="adm-card border-l-4 p-4" style={{ borderLeftColor: "var(--adm-warn)" }}>
          <span className="adm-warn text-sm font-semibold">⚠ The site is currently shut down for non-admins.</span>
        </div>
      )}

      <div className="adm-card space-y-3 p-5">
        <div>
          <h2 className="text-sm font-semibold">Full shutdown</h2>
          <p className="adm-faint mt-1 text-xs">
            Lock the public site behind a full-screen message with a custom background colour.
          </p>
        </div>
        <SiteControlForm
          initialShutdown={s?.shutdown ?? false}
          initialHeadline={s?.headline ?? ""}
          initialMessage={s?.message ?? ""}
          initialBgColor={s?.bgColor ?? DEFAULT_SHUTDOWN_BG}
        />
      </div>

      <div className="adm-card space-y-3 p-5">
        <div>
          <h2 className="text-sm font-semibold">Payments</h2>
          <p className="adm-faint mt-1 text-xs">
            Pause deposits and withdrawals/payouts (everything that touches the Treasury) while browsing,
            contributing, and posting updates keep working.
          </p>
        </div>
        {s?.paymentsPaused && (
          <div className="adm-card border-l-4 p-3" style={{ borderLeftColor: "var(--adm-warn)" }}>
            <span className="adm-warn text-xs font-semibold">
              ⏸ Payments are currently paused. Deposits and withdrawals are blocked.
            </span>
          </div>
        )}
        <PaymentsControlForm initialPaused={s?.paymentsPaused ?? false} initialMessage={s?.paymentsMessage ?? ""} />
      </div>

      <div className="adm-card space-y-3 p-5">
        <div>
          <h2 className="text-sm font-semibold">Top banner / featured media</h2>
          <p className="adm-faint mt-1 text-xs">
            Show an uploaded image or video pinned to the very top of every public page, above everything else.
          </p>
        </div>
        {s?.topMediaEnabled && s?.topMediaUrl && (
          <div className="adm-card border-l-4 p-3" style={{ borderLeftColor: "var(--adm-accent)" }}>
            <span className="adm-pos text-xs font-semibold">▶ Featured media is currently live at the top of the site.</span>
          </div>
        )}
        <FeaturedMediaForm
          initialEnabled={s?.topMediaEnabled ?? false}
          initialUrl={s?.topMediaUrl ?? ""}
          initialType={s?.topMediaType ?? ""}
          initialAlt={s?.topMediaAlt ?? ""}
          initialLink={s?.topMediaLink ?? ""}
          initialAutoplay={s?.topMediaAutoplay ?? true}
          initialLoop={s?.topMediaLoop ?? true}
        />
      </div>
    </div>
  );
}
