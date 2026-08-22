import type { CSSProperties } from "react";
import { Emoji } from "@/components/emoji";
import { signOutAction } from "@/lib/actions/auth";

/**
 * Full-screen lockout shown to a suspended or banned account across the whole site.
 * Purely presentational (no server imports) so it renders both in the (site) layout
 * and, if ever needed, inside a preview. Mirrors MaintenanceScreen's look so the two
 * lockouts feel like one system.
 *
 * SUSPENDED is reversible ("temporarily suspended"); BANNED is permanent. Both hide
 * the account's publications + posts from everyone and block every action.
 */
export function AccountLockoutScreen({
  banned,
  reason,
}: {
  banned: boolean;
  reason: string | null;
}) {
  const outer: CSSProperties = { backgroundColor: "#0b0b0d", minHeight: "100vh" };
  const card: CSSProperties = {
    background: "rgba(8, 10, 14, 0.62)",
    borderColor: "rgba(255, 255, 255, 0.14)",
    backdropFilter: "blur(8px)",
    color: "#ffffff",
  };
  return (
    <div style={outer} className="flex w-full items-center justify-center p-6">
      <div className="w-full max-w-lg rounded-2xl border px-7 py-9 text-center shadow-2xl" style={card}>
        <div className="mb-3 text-4xl" aria-hidden>
          <Emoji e="🚫" />
        </div>
        <h1 className="text-2xl font-bold tracking-tight">
          {banned ? "Your account is banned" : "Your account is suspended"}
        </h1>
        <p className="mt-3 text-[0.95rem] leading-relaxed" style={{ color: "rgba(255, 255, 255, 0.82)" }}>
          {banned
            ? "Your access to Gnomestack has been permanently removed by a moderator. Your publications and posts are no longer visible."
            : "A moderator has temporarily suspended your account. While it's suspended, your publications and posts are hidden and you can't post, comment, buy, or withdraw."}
        </p>
        {reason && (
          <div
            className="mt-5 rounded-lg border px-4 py-3 text-left text-sm whitespace-pre-wrap"
            style={{ borderColor: "rgba(255,255,255,0.14)", background: "rgba(255,255,255,0.04)", color: "rgba(255,255,255,0.9)" }}
          >
            <span className="block text-xs uppercase tracking-wider" style={{ color: "rgba(255,255,255,0.5)" }}>
              Reason
            </span>
            {reason}
          </div>
        )}
        <form action={signOutAction} className="mt-7">
          <button
            type="submit"
            className="text-xs underline-offset-4 hover:underline"
            style={{ color: "rgba(255, 255, 255, 0.5)" }}
          >
            Sign out
          </button>
        </form>
      </div>
    </div>
  );
}
