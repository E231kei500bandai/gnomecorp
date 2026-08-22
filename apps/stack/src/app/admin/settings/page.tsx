import { requireArea } from "@/lib/auth";
import { getSiteSettings, getAdminWebhookUrl } from "@/lib/site-settings";
import { DEFAULT_SHUTDOWN_BG } from "@/lib/site-status";
import { SiteControlForm } from "@/components/admin/site-control-form";
import { PaymentsControlForm } from "@/components/admin/payments-control-form";
import { FeaturedMediaForm } from "@/components/admin/featured-media-form";
import { AwardsControlForm, CommentMediaControlForm, PostMediaControlForm, AdminWebhookControlForm } from "@/components/admin/forms";
import { SettingsSection, StatusBanner } from "@/components/admin/ui";
import { Emoji } from "@/components/emoji";

export const dynamic = "force-dynamic";

export default async function AdminSettingsPage() {
  await requireArea("settings");
  const s = await getSiteSettings();
  const adminWebhookUrl = await getAdminWebhookUrl();
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold">Site control</h1>
        <p className="adm-faint mt-1 text-xs">
          Two independent switches: a full shutdown (locks everyone out) and a payments pause (blocks Treasury
          cash-in/out only). Admins are never locked out of either.
        </p>
      </div>

      {/* Top-level shutdown alert - larger than the per-section StatusBanners below. */}
      {s?.shutdown && (
        <div className="adm-card border-l-4 p-4" style={{ borderLeftColor: "var(--adm-warn)" }}>
          <span className="adm-warn text-sm font-semibold"><Emoji e="⚠" label="Warning" /> The site is currently shut down for non-admins.</span>
        </div>
      )}

      <SettingsSection
        title="Full shutdown"
        description="Lock the public site behind a full-screen message with a custom background colour."
      >
        <SiteControlForm
          initialShutdown={s?.shutdown ?? false}
          initialHeadline={s?.headline ?? ""}
          initialMessage={s?.message ?? ""}
          initialBgColor={s?.bgColor ?? DEFAULT_SHUTDOWN_BG}
        />
      </SettingsSection>

      <SettingsSection
        title="Payments"
        description="Pause deposits and withdrawals/payouts (everything that touches the Treasury) while reading, posting, and internal purchases keep working."
      >
        {s?.paymentsPaused && (
          <StatusBanner><Emoji e="⏸" label="Paused" /> Payments are currently paused. Deposits and withdrawals are blocked.</StatusBanner>
        )}
        <PaymentsControlForm initialPaused={s?.paymentsPaused ?? false} initialMessage={s?.paymentsMessage ?? ""} />
      </SettingsSection>

      <SettingsSection
        title="Top banner / featured media"
        description="Show an uploaded image or video pinned to the very top of every public page, above everything else."
      >
        {s?.topMediaEnabled && s?.topMediaUrl && (
          <StatusBanner><Emoji e="▶" label="Live" /> Featured media is currently live at the top of the site.</StatusBanner>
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
      </SettingsSection>

      <SettingsSection
        title="Comment media"
        description={
          <>
            Let readers attach images and short videos (up to 8 MB) to comments. Monitor and moderate uploads from the{" "}
            <a href="/admin/comment-media" className="adm-link">
              Comment media
            </a>{" "}
            feed.
          </>
        }
      >
        {!(s?.commentMediaEnabled ?? true) && (
          <StatusBanner><Emoji e="⏸" label="Off" /> Comment image/video uploads are currently turned off.</StatusBanner>
        )}
        <CommentMediaControlForm initialEnabled={s?.commentMediaEnabled ?? true} />
      </SettingsSection>

      <SettingsSection
        title="Post media"
        description={
          <>
            Let authors embed images and short videos (up to 8 MB) inline in post bodies. Monitor and moderate uploads
            from the{" "}
            <a href="/admin/post-media" className="adm-link">
              Post media
            </a>{" "}
            feed.
          </>
        }
      >
        {!(s?.postMediaEnabled ?? true) && (
          <StatusBanner><Emoji e="⏸" label="Off" /> Inline post image/video uploads are currently turned off.</StatusBanner>
        )}
        <PostMediaControlForm initialEnabled={s?.postMediaEnabled ?? true} />
      </SettingsSection>

      <SettingsSection
        title="Reader awards"
        description={
          <>
            Let readers send paid awards (tips) on posts. The full amount goes to the post author. Monitor and moderate
            award messages from the{" "}
            <a href="/admin/awards" className="adm-link">
              Awards
            </a>{" "}
            feed.
          </>
        }
      >
        {!(s?.awardsEnabled ?? true) && <StatusBanner><Emoji e="⏸" label="Off" /> Reader awards are currently turned off.</StatusBanner>}
        <AwardsControlForm initialEnabled={s?.awardsEnabled ?? true} />
      </SettingsSection>

      <SettingsSection
        title="DemocracyCraft news"
        description="Point this at the GnomeCorp channel registered with DemocracyCraft as a news source. Posts you push to it from a post's admin moderation row are relayed into the server's #news channel as a rich embed (the same format as the publication and reader webhooks)."
      >
        {adminWebhookUrl && <StatusBanner><Emoji e="📰" label="Configured" /> A news webhook is configured.</StatusBanner>}
        <AdminWebhookControlForm initialUrl={adminWebhookUrl ?? ""} />
      </SettingsSection>
    </div>
  );
}
