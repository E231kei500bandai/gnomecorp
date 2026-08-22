import { Emoji } from "@/components/emoji";

/**
 * Site-wide notice shown at the very top when payments are paused. Informational
 * (everyone sees it, including admins); the actual blocking happens server-side
 * in the deposit/withdrawal/payout flows. Purely presentational.
 */
export function PaymentsBanner({ message }: { message: string }) {
  return (
    <div
      role="status"
      className="w-full px-4 py-2 text-center text-sm bg-[var(--gf-accent-soft)] text-[var(--gf-accent-ink)] border-b border-[var(--gf-accent)]"
    >
      <span aria-hidden className="mr-1">
        <Emoji e="⏸" />
      </span>
      <span className="font-semibold">Payments paused.</span> <span>{message}</span>
    </div>
  );
}
