import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { journalCsvLines } from "@/lib/whisper/journal-data";

/**
 * Complete, uncapped journal CSV honouring the viewer's filters. Fragment level,
 * postingId ascending, regardless of the page's rollup or sort state.
 *
 * The gate is written by hand rather than copied from the audit export, because the
 * one line that has to change is the one line that still typechecks if it does not.
 * `Area` is a union so a typo fails to compile, but "audit" is a perfectly valid
 * area, and ADMIN holds audit while whisper is SUPER_ADMIN only. A copied gate would
 * hand every ADMIN the owner's entire personal financial history while the whisper
 * pages kept refusing that same ADMIN, so the leak would be invisible from the UI.
 *
 * 403 rather than a redirect. requireArea is area-correct and mechanism-wrong here:
 * it fails by redirect(), which a route handler serves as a 307, so a denied click
 * would follow it and save the homepage HTML under a .csv name. requireAdmin() and
 * isSiteAdmin() both return true for ADMIN and are never the right predicate for
 * this area.
 */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user || !can(user.role, "whisper", "read")) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  const sp = new URL(req.url).searchParams;
  const lines = journalCsvLines({
    account: sp.get("account") ?? undefined,
    cls: sp.get("cls") ?? undefined,
    tradeKind: sp.get("tradeKind") ?? undefined,
    counterparty: sp.get("counterparty") ?? undefined,
    item: sp.get("item") ?? undefined,
    memo: sp.get("memo") ?? undefined,
    from: sp.get("from") ?? undefined,
    to: sp.get("to") ?? undefined,
  });

  // Streamed, not buffered: the export is uncapped by design, since a truncated
  // journal is an evidence-integrity failure.
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      const { value, done } = await lines.next();
      if (done) c.close();
      else c.enqueue(enc.encode(value));
    },
    cancel: () => void lines.return(undefined),
  });

  const stamp = new Date().toISOString().slice(0, 10);
  return new NextResponse(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="gnomewhisper-ledger-${stamp}.csv"`,
      // This payload is the owner's personal financial history.
      "Cache-Control": "no-store",
    },
  });
}
