import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getUserBalance } from "@/lib/ledger";
import { getUnreadCount } from "@/lib/notifications";
import { toMoneyString } from "@/lib/money";

// The header's live-status feed: wallet balance + unread notification count.
// Polled by the client status store (focus / interval / after money actions)
// so a deposit landing in-game or a notification arriving shows up without a
// page navigation. Two indexed reads; cheap enough to poll.
export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ signedIn: false }, { status: 401 });
  const [balance, unread] = await Promise.all([getUserBalance(user.id), getUnreadCount(user.id)]);
  return NextResponse.json(
    { signedIn: true, balance: toMoneyString(balance), unread },
    { headers: { "Cache-Control": "no-store" } },
  );
}
