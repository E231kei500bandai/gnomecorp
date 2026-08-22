import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";

/** Query + CSV helpers shared by the audit page and its export route. */

export const AUDIT_SORTS = ["time", "actor", "action"] as const;
export type AuditSort = (typeof AUDIT_SORTS)[number];
export type SortDir = "asc" | "desc";

export interface AuditFilters {
  from?: string; // ISO date; at >= start of this day (UTC)
  to?: string; // ISO date; at <= end of this day (inclusive)
  actor?: string; // prefix match (full ids or the truncated display form both work)
  action?: string; // prefix match ("campaign." selects the namespace)
}

export function auditWhere(f: AuditFilters): Prisma.AuditLogWhereInput {
  const and: Prisma.AuditLogWhereInput[] = [];
  if (f.actor?.trim()) and.push({ actor: { startsWith: f.actor.trim() } });
  if (f.action?.trim()) and.push({ action: { startsWith: f.action.trim() } });
  const at: Prisma.DateTimeFilter = {};
  if (f.from && !Number.isNaN(Date.parse(f.from))) at.gte = new Date(Date.parse(f.from));
  if (f.to && !Number.isNaN(Date.parse(f.to))) at.lt = new Date(Date.parse(f.to) + 86_400_000);
  if (at.gte || at.lt) and.push({ at });
  return and.length ? { AND: and } : {};
}

export async function getAuditPage(opts: {
  page?: number;
  sort?: AuditSort;
  dir?: SortDir;
  pageSize?: number;
  filters?: AuditFilters;
}) {
  const pageSize = opts.pageSize ?? 50;
  const page = Math.max(1, opts.page ?? 1);
  const sort: AuditSort = (AUDIT_SORTS as readonly string[]).includes(opts.sort ?? "") ? (opts.sort as AuditSort) : "time";
  const dir: SortDir = opts.dir === "asc" ? "asc" : "desc";
  const where = auditWhere(opts.filters ?? {});

  // id is the stable tiebreak for deterministic OFFSET pagination.
  const orderBy: Prisma.AuditLogOrderByWithRelationInput[] =
    sort === "action"
      ? [{ action: dir }, { at: "desc" }, { id: "desc" }]
      : sort === "actor"
        ? [{ actor: dir }, { at: "desc" }, { id: "desc" }]
        : [{ at: dir }, { id: "desc" }];

  const [rows, total] = await Promise.all([
    prisma.auditLog.findMany({ where, orderBy, skip: (page - 1) * pageSize, take: pageSize }),
    prisma.auditLog.count({ where }),
  ]);
  return { rows, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)), sort, dir };
}

/** Distinct action names, for the filter select (namespace prefixes derived on top). */
export async function distinctAuditActions(): Promise<string[]> {
  const rows = await prisma.auditLog.findMany({ distinct: ["action"], select: { action: true }, orderBy: { action: "asc" } });
  return rows.map((r) => r.action);
}

function cell(v: unknown): string {
  const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  return `"${s.replace(/"/g, '""')}"`;
}

function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers.map(cell).join(","), ...rows.map((r) => r.map(cell).join(","))].join("\n");
}

/**
 * Complete audit-trail CSV for a filter window: NO row cap (a truncated audit
 * export is an evidence-integrity failure). Chronological by default.
 */
export async function buildAuditCsv(filters: AuditFilters, order: SortDir = "asc"): Promise<string> {
  const where = auditWhere(filters);
  const BATCH = 5000;
  const rows: unknown[][] = [];
  for (let skip = 0; ; skip += BATCH) {
    const page = await prisma.auditLog.findMany({ where, orderBy: [{ at: order }, { id: order }], skip, take: BATCH });
    if (page.length === 0) break;
    for (const r of page) rows.push([r.at.toISOString(), r.actor, r.action, r.detail]);
    if (page.length < BATCH) break;
  }
  return toCsv(["at", "actor", "action", "detail"], rows);
}
