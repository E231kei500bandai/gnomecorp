import Link from "next/link";
import { PageShell, Card } from "@/components/ui";

export default function NotFound() {
  return (
    <PageShell width="reading">
      <div className="flex flex-1 items-center justify-center py-10">
        <Card className="flex w-full max-w-md flex-col items-center gap-4 text-center">
          <div className="gf-display text-4xl text-[color:var(--gf-primary)]">404</div>
          <h1 className="gf-display text-2xl">Page not found</h1>
          <Link href="/" className="gf-btn gf-btn-primary">
            Station
          </Link>
        </Card>
      </div>
    </PageShell>
  );
}
