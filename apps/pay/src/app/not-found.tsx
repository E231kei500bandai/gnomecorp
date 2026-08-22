import Link from "next/link";
import { PageShell, Card } from "@/components/ui";

/** 404 shown for unmatched routes. */
export default function NotFound() {
  return (
    <PageShell width="reading">
      <div className="flex flex-1 items-center justify-center py-10">
        <Card className="flex w-full max-w-md flex-col items-center gap-4 text-center">
          <div className="gf-display text-4xl text-[color:var(--gf-primary)]">404</div>
          <h1 className="gf-display text-2xl">Page not found</h1>
          <p className="text-sm text-[color:var(--gf-muted)]">
            The page you are after moved or never existed. Everything else is still where you left it.
          </p>
          <Link href="/" className="gf-btn gf-btn-primary">
            Back to GnomePay
          </Link>
        </Card>
      </div>
    </PageShell>
  );
}
