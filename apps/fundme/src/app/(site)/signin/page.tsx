import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { signInDiscordAction } from "@/lib/actions/auth";
import { Heading, Panel } from "@/components/mc-ui";
import { SubmitButton } from "@/components/submit-button";

export const metadata = { title: "Sign in · GnomeFundMe" };

export default async function SignInPage() {
  const user = await getCurrentUser();
  if (user) redirect("/");

  return (
    <div className="max-w-md mx-auto px-4 mt-12">
      <Panel className="text-center space-y-5 py-8">
        <Heading>Welcome to GnomeFundMe</Heading>
        <p className="text-sm text-[var(--gf-muted)]">
          Sign in with Discord to back campaigns or start your own. You&apos;ll link your Minecraft account to add
          funds and receive payouts.
        </p>
        <form action={signInDiscordAction}>
          <SubmitButton pendingLabel="Redirecting...">Continue with Discord</SubmitButton>
        </form>
        <p className="text-xs text-[var(--gf-faint)]">
          Balances are DemocracyCraft server currency only. By continuing you agree to our terms.
        </p>
      </Panel>
    </div>
  );
}
