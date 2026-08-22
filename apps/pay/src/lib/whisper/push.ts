import "@/lib/server-guard";
import { prisma } from "@/lib/db";

/**
 * The whisper push channel.
 *
 * Its own webhook, deliberately separate from the ads notifier. That one hardcodes the
 * ads Discord webhook, and whisper carries account balances and player names: routing
 * personal financial detail down a channel provisioned for ad alerts is a disclosure
 * decision nobody made.
 *
 * Dedup is persisted on the finding row as (deliveredAt, deliveredHash), not held in a
 * per-instance Map. An in-memory map re-fires everything on every worker boot, which is
 * how a quiet alert channel becomes one nobody reads.
 *
 * One message per state transition, and only for integrity findings or decisions above
 * a money floor. No digest, no daily summary: a summary that arrives whether or not
 * anything happened teaches the reader that arrival means nothing.
 */

const PUSH_FLOOR = 5_000;
const MAX_PER_RUN = 5;

export interface PushResult {
  sent: number;
  suppressed: number;
  skipped?: string;
}

export async function whisperPush(): Promise<PushResult> {
  const url = process.env.WHISPER_DISCORD_WEBHOOK?.trim();
  if (!url) return { sent: 0, suppressed: 0, skipped: "no whisper webhook configured" };

  const open = await prisma.whisperFinding.findMany({
    where: { state: "OPEN", ackAt: null },
    orderBy: [{ severity: "asc" }, { weight: "desc" }],
  });

  // The fold: every integrity finding regardless of size, plus decisions that carry
  // real money. A broken tie of 0.01 is worth a message; a dormant 40.00 is not.
  const worth = open.filter((f) => f.severity === "INTEGRITY" || Number(f.weight) >= PUSH_FLOOR);
  // Already delivered at THIS evidence. A finding whose evidence has not moved has
  // nothing new to say, however many times the job runs.
  const fresh = worth.filter((f) => f.deliveredHash !== f.evidenceHash);

  let sent = 0;
  for (const f of fresh.slice(0, MAX_PER_RUN)) {
    const lines = [
      `**${f.kind}** on ${f.subjectType} \`${f.subjectKey}\``,
      Number(f.weight) > 0 ? `At stake: ${f.weight.toString()}` : null,
      "```",
      JSON.stringify(f.evidence, null, 1).slice(0, 800),
      "```",
    ]
      .filter(Boolean)
      .join("\n");

    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: lines.slice(0, 1900) }),
      signal: AbortSignal.timeout(10_000),
    });
    // A failed post leaves deliveredHash alone, so the next run retries rather than
    // marking a message delivered that nobody received.
    if (!res.ok) continue;

    await prisma.whisperFinding.update({
      where: { id: f.id },
      data: { deliveredAt: new Date(), deliveredHash: f.evidenceHash },
    });
    sent++;
  }

  return { sent, suppressed: worth.length - fresh.length };
}

export { PUSH_FLOOR };
