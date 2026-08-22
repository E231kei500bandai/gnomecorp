import { redirect } from "next/navigation";
import { AUTH_METHODS, getCurrentUser, safeInternalPath, signIn } from "@/lib/auth";
import { PageShell, Card } from "@/components/ui";

export const metadata = { title: "Sign in - GnomeRadio" };
export const dynamic = "force-dynamic";

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const { from } = await searchParams;
  const returnTo = safeInternalPath(from);
  const user = await getCurrentUser();
  if (user) redirect(returnTo ?? "/");

  return (
    <PageShell width="reading">
      <div className="flex flex-1 items-center justify-center">
        <Card className="w-full max-w-sm text-center">
          <h1 className="gf-display text-2xl">Sign in</h1>

          {AUTH_METHODS.discord && (
            <form
              className="mt-5"
              action={async () => {
                "use server";
                await signIn("discord", { redirectTo: returnTo ?? "/" });
              }}
            >
              <button type="submit" className="gf-btn gf-btn-primary w-full">
                Sign in with Discord
              </button>
            </form>
          )}

          {AUTH_METHODS.devOperator && (
            <form
              className="mt-3"
              action={async () => {
                "use server";
                await signIn("dev-operator", { redirectTo: returnTo ?? "/" });
              }}
            >
              <button type="submit" className="gf-btn w-full">
                Continue as local operator
              </button>
            </form>
          )}

          {!AUTH_METHODS.discord && !AUTH_METHODS.devOperator && (
            // Operational fact, not copy: with neither path configured there is no way
            // in, and the reader is whoever just deployed this.
            <p className="mt-5 text-sm text-[color:var(--gf-muted)]">
              No sign-in method is configured. Set AUTH_DISCORD_ID and AUTH_DISCORD_SECRET.
            </p>
          )}
        </Card>
      </div>
    </PageShell>
  );
}
