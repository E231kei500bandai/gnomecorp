import "@/lib/server-guard";
import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { type Period, resolvePeriod } from "@/lib/period";
import { getFinancialReport, generalLedgerRows, type FinancialReport } from "@/lib/financials";
import { latestReconciliationBefore, type ReconciliationSnapshot } from "@/lib/reconcile";

/**
 * Frozen, hashed financial report packs - the retained tax-exemption packet.
 * Statements ALSO recompute on demand from the append-only ledger, but a filing
 * is a point-in-time attestation, so we freeze the exact bytes and store a
 * SHA-256 over the canonical content. The content is deterministic for a CLOSED
 * period (no live values): the volatile live-reconciliation memo is stripped and
 * the reconciliation is attached from the persisted month-end snapshot instead.
 */

interface PackContent {
  entity: { legalName: string; taxId: string; address: string; jurisdiction: string; treasuryAccountId: number };
  report: FinancialReport;
  reconciliation: ReconciliationSnapshot | null;
  generalLedger: Awaited<ReturnType<typeof generalLedgerRows>>;
}

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return Object.keys(o).sort().reduce<Record<string, unknown>>((acc, k) => {
      acc[k] = stable(o[k]);
      return acc;
    }, {});
  }
  return v;
}

/** Canonical (key-sorted) JSON, so the hash is stable across recomputes. */
export function canonicalJson(v: unknown): string {
  return JSON.stringify(stable(v));
}

export function sha256Hex(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

/** Deterministic content for a period (no timestamps / no live values). */
export async function buildPackContent(period: Period): Promise<PackContent> {
  const [report, reconciliation, generalLedger] = await Promise.all([
    getFinancialReport(period),
    latestReconciliationBefore(period.end),
    generalLedgerRows(period.start, period.end),
  ]);
  // Strip the volatile live-reconciliation memo so the hash is reproducible.
  const frozenReport: FinancialReport = { ...report, balanceSheet: { ...report.balanceSheet, liveMemo: null } };
  return {
    entity: {
      legalName: env.orgLegalName(),
      taxId: env.orgTaxId(),
      address: env.orgAddress(),
      jurisdiction: env.orgJurisdiction(),
      treasuryAccountId: env.firmAccountId(),
    },
    report: frozenReport,
    reconciliation,
    generalLedger,
  };
}

export interface PackSummary {
  id: string;
  periodKey: string;
  kind: string;
  label: string;
  contentHash: string;
  generatedById: string | null;
  createdAt: string;
}

function summarize(r: { id: string; periodKey: string; kind: string; label: string; contentHash: string; generatedById: string | null; createdAt: Date }): PackSummary {
  return {
    id: r.id,
    periodKey: r.periodKey,
    kind: r.kind,
    label: r.label,
    contentHash: r.contentHash,
    generatedById: r.generatedById,
    createdAt: r.createdAt.toISOString(),
  };
}

/** Freeze a report pack for a period. `kind`: "initial" | "monthly" | "custom". */
export async function generateReportPack(period: Period, kind: string, generatedById?: string): Promise<PackSummary> {
  const content = await buildPackContent(period);
  const contentHash = sha256Hex(canonicalJson(content));
  const row = await prisma.reportPack.create({
    data: {
      periodKey: period.key,
      kind,
      label: period.label,
      periodStart: period.start,
      periodEnd: period.end,
      contentHash,
      statements: content as unknown as object,
      generatedById: generatedById ?? null,
    },
  });
  return summarize(row);
}

export async function listReportPacks(): Promise<PackSummary[]> {
  const rows = await prisma.reportPack.findMany({ orderBy: { createdAt: "desc" }, take: 500 });
  return rows.map(summarize);
}

export async function getReportPack(id: string) {
  return prisma.reportPack.findUnique({ where: { id } });
}

export interface PackVerification {
  tamperOk: boolean; // stored bytes still hash to the stored hash (no tampering)
  ledgerMatches: boolean; // recomputing from the ledger reproduces the stored hash
  storedHash: string;
  recomputedHash: string;
}

/**
 * Verify a stored pack two ways: (1) the stored statements still hash to the
 * recorded contentHash (tamper check - always valid), and (2) recomputing from
 * the current ledger reproduces that hash (only expected to hold for a CLOSED
 * period, since an open-ended pack's ledger keeps moving).
 */
export async function verifyReportPack(id: string): Promise<PackVerification | null> {
  const row = await prisma.reportPack.findUnique({ where: { id } });
  if (!row) return null;
  const tamperOk = sha256Hex(canonicalJson(row.statements)) === row.contentHash;
  const period = resolvePeriod(row.periodKey);
  const recomputedHash = sha256Hex(canonicalJson(await buildPackContent(period)));
  return { tamperOk, ledgerMatches: recomputedHash === row.contentHash, storedHash: row.contentHash, recomputedHash };
}
