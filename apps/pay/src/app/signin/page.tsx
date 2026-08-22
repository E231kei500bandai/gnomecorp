import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser, safeInternalPath, signIn } from "@/lib/auth";
import { PageShell, Card } from "@/components/ui";

export const metadata = { title: "Sign in · GnomePay" };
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
          <h1 className="gf-display text-2xl">Sign in to GnomePay</h1>
          <p className="mt-2 text-sm text-[color:var(--gf-muted)]">
            Fund ads, take payouts, and run ads on your own site, all from one wallet.
          </p>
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
          <p className="mt-4 text-xs text-[color:var(--gf-faint)]">
            Signing in accepts the{" "}
            <Link href="/terms" className="underline transition-colors hover:text-[color:var(--gf-text)]">
              Terms
            </Link>{" "}
            and{" "}
            <Link href="/privacy" className="underline transition-colors hover:text-[color:var(--gf-text)]">
              Privacy Policy
            </Link>
            .
          </p>
        </Card>
      </div>
    </PageShell>
  );
}
