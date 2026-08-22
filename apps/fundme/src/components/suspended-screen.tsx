/**
 * Full-screen lockout shown to a suspended user on every player-facing page.
 * Purely presentational (no server imports). The account is signed in but barred,
 * so we offer a sign-out rather than a sign-in link.
 */
export function SuspendedScreen({ reason }: { reason?: string | null }) {
  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-[var(--gf-bg)] p-6">
      <div className="w-full max-w-lg rounded-2xl border border-[var(--gf-border)] bg-[var(--gf-surface)] px-7 py-9 text-center shadow-2xl">
        <div className="mb-3 text-4xl" aria-hidden>
          🚫
        </div>
        <h1 className="text-2xl font-bold tracking-tight text-[var(--gf-text)]">Your account is suspended</h1>
        <p className="mt-3 text-[0.95rem] leading-relaxed text-[var(--gf-muted)]">
          This account has been suspended for breaking the GnomeFundMe rules. You can&apos;t browse,
          create campaigns, or contribute while suspended. If you think this is a mistake, contact a
          GnomeCorp administrator.
        </p>
        {reason?.trim() && (
          <div className="mt-4 rounded-lg border border-[var(--gf-border)] bg-[var(--gf-surface-2)] px-4 py-3 text-left">
            <div className="text-[0.6rem] font-semibold uppercase tracking-wide text-[var(--gf-faint)]">Reason</div>
            <p className="mt-1 text-sm text-[var(--gf-text)] whitespace-pre-wrap">{reason.trim()}</p>
          </div>
        )}
        <a
          href="/api/auth/signout"
          className="mt-7 inline-block text-xs text-[var(--gf-faint)] underline-offset-4 hover:underline"
        >
          Sign out
        </a>
      </div>
    </div>
  );
}
