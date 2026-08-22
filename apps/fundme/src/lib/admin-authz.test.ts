import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Structural authz guard for the admin panel.
 *
 * Server Actions are individually-addressable POST endpoints: they do NOT inherit
 * the /admin layout gate, so the per-action role check is the ONLY security
 * boundary on each one. This test reads the admin action source and asserts every
 * exported async action enforces a WRITE gate: either directly (requireWrite /
 * requireAdmin / assertAdmin) or by delegating to a local helper that does.
 *
 * Combined with rbac.test.ts (which proves the capability matrix denies write to
 * every read-only role), this gives end-to-end coverage that a moderator / staff /
 * legal / government role can never mutate, without mocking auth or the DB.
 *
 * A static source check on purpose: imports nothing from the app, so no DB/env needed.
 */

const ROOT = process.cwd();

function walk(dir: string, match: (f: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full, match));
    else if (match(full)) out.push(full);
  }
  return out;
}

const isTs = (f: string) => f.endsWith(".ts") && !f.endsWith(".test.ts");

function adminActionFiles(): string[] {
  const files: string[] = [];
  const single = join(ROOT, "src/lib/actions/admin.ts");
  if (existsSync(single)) files.push(single);
  files.push(...walk(join(ROOT, "src/lib/actions/admin"), isTs));
  return files;
}

// A mutating action must enforce WRITE. requireArea (a READ gate) is deliberately
// rejected here: reading an area never authorizes mutating it.
const DIRECT_GATE = /\b(requireWrite|requireAdmin|assertAdmin|assertCanWrite)\s*\(/;

function functionBodies(src: string): Map<string, string> {
  const boundRe = /^(?:export\s+)?(?:async\s+function|function|const|interface|type|class|enum)\b/gm;
  const bounds: number[] = [];
  for (let m; (m = boundRe.exec(src)); ) bounds.push(m.index);
  bounds.push(src.length);

  const defRe = /^(?:export\s+)?(?:async\s+)?function\s+(\w+)/gm;
  const map = new Map<string, string>();
  for (let m; (m = defRe.exec(src)); ) {
    const start = m.index;
    const end = bounds.find((b) => b > start) ?? src.length;
    map.set(m[1], src.slice(start, end));
  }
  return map;
}

function gatedNames(bodies: Map<string, string>): Set<string> {
  const gated = new Set<string>();
  for (const [name, body] of bodies) if (DIRECT_GATE.test(body)) gated.add(name);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, body] of bodies) {
      if (gated.has(name)) continue;
      for (const g of gated) {
        if (new RegExp(`\\b${g}\\s*\\(`).test(body)) {
          gated.add(name);
          changed = true;
          break;
        }
      }
    }
  }
  return gated;
}

const EXPORTED_ASYNC = /^export\s+async\s+function\s+(\w+)/gm;

describe("admin action authz coverage", () => {
  const files = adminActionFiles();

  it("finds the admin action source (guards against a broken glob giving a false pass)", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  const all: { name: string; file: string; gated: boolean }[] = [];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    const bodies = functionBodies(src);
    const gated = gatedNames(bodies);
    const label = f.replace(ROOT, "").replace(/\\/g, "/");
    for (let m; (m = EXPORTED_ASYNC.exec(src)); ) all.push({ name: m[1], file: label, gated: gated.has(m[1]) });
  }

  it("discovers a plausible number of admin actions", () => {
    expect(all.length).toBeGreaterThanOrEqual(8);
  });

  it("EVERY exported async admin action enforces a write gate (directly or via a gated helper)", () => {
    const ungated = all.filter((a) => !a.gated).map((a) => `${a.file} :: ${a.name}`);
    expect(ungated, `Ungated admin action(s); read-only roles could mutate via direct POST:\n${ungated.join("\n")}`).toEqual([]);
  });

  // The money-moving / account-mutating actions must always be present AND gated.
  const CRITICAL = [
    "firmWithdrawAction",
    "previewFirmWithdrawal",
    "refundContributionAction",
    "attributeUnattributedAction",
    "sweepUnattributedAction",
    "retryWithdrawalsAction",
    "campaignAdminAction",
    "setSiteStatusAction",
    "setPaymentsStatusAction",
  ];
  it.each(CRITICAL)("critical admin action %s is present and gated", (name) => {
    const found = all.find((a) => a.name === name);
    expect(found, `${name} was not found in src/lib/actions/admin; did it move?`).toBeTruthy();
    expect(found?.gated, `${name} is missing its write gate`).toBe(true);
  });
});

describe("admin route-handler authz coverage", () => {
  const routes = walk(join(ROOT, "src/app/admin"), (f) => f.endsWith("route.ts") || f.endsWith("route.tsx"));

  it("every admin Route Handler performs a role/capability check", () => {
    const ungated = routes
      .filter((f) => {
        const src = readFileSync(f, "utf8");
        // Accept a write/admin gate, a capability check (can(...)), or an explicit inline role check.
        return !(DIRECT_GATE.test(src) || /\bcan\s*\(/.test(src) || /role\s*[!=]==?\s*["']ADMIN["']/.test(src));
      })
      .map((f) => f.replace(ROOT, "").replace(/\\/g, "/"));
    expect(ungated, `Admin route handler(s) with no role gate:\n${ungated.join("\n")}`).toEqual([]);
  });
});
