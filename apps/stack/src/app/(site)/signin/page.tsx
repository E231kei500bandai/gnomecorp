import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser, safeInternalPath } from "@/lib/auth";
import { signInDiscordAction } from "@/lib/actions/auth";
import { Heading, Panel } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";

export const metadata = { title: "Sign in" };

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const { from } = await searchParams;
  const returnTo = safeInternalPath(from);
  const user = await getCurrentUser();
  if (user) redirect(returnTo ?? "/");

  return (
    <div className="max-w-md mx-auto px-4 mt-12">
      <Panel className="text-center space-y-5 py-8">
        <Heading>Welcome to Gnomestack</Heading>
        <p className="text-sm text-[var(--gf-muted)]">
          Sign in with Discord to subscribe to writers or start your own publication. You&apos;ll link your Minecraft
          account to add funds and receive payouts.
        </p>
        <form action={signInDiscordAction}>
          {returnTo && <input type="hidden" name="from" value={returnTo} />}
          <SubmitButton pendingLabel="Redirecting">Continue with Discord</SubmitButton>
        </form>
        <p className="text-xs text-[var(--gf-faint)]">
          Balances are DemocracyCraft server currency only. By continuing you agree to our{" "}
          <Link href="/terms" className="gf-link">
            terms
          </Link>
          .
        </p>
      </Panel>
    </div>
  );
}
