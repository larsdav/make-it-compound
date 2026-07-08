/**
 * checkAuditChainIntegrity full-window coverage (src/workers/cron/audit-integrity.ts).
 *
 * Regression (audit-cron finding #19): the daily check used to fetch only the
 * OLDEST MAX_ROWS rows (ORDER BY created_at ASC LIMIT 10000), so once the 90-day
 * hot window exceeded that slice the most-RECENT audit rows were never chain-
 * verified — a targeted edit/deletion of a recent row went undetected for weeks.
 *
 * The cron now keyset-paginates the ENTIRE hot window in (created_at, id) order
 * and, when the per-run row ceiling is hit before the window ends, fires a
 * distinct COVERAGE alert instead of silently truncating. These tests pin:
 *   1. multi-page walk verifies the whole window clean (windowComplete:true),
 *   2. an in-place edit of a RECENT (last-page) row is detected,
 *   3. hitting the ceiling fires a coverage alert (windowComplete:false), does
 *      NOT masquerade as a tamper alert, and dedups to once per day.
 */

import crypto from "node:crypto";
import {
  checkAuditChainIntegrity,
  type AuditIntegrityEnv,
} from "@/src/workers/cron/audit-integrity";
import type { AuditChainRow } from "@/lib/audit";

const GENESIS = "0".repeat(64);

// Re-derive the canonical payload + hash exactly as lib/audit.ts does so the
// fixtures produce chains the real verifier accepts (pins the wire format).
function canonical(r: Omit<AuditChainRow, "prev_hash" | "row_hash">): string {
  return JSON.stringify({
    id:            r.id,
    user_id:       r.user_id,
    action:        r.action,
    resource_type: r.resource_type,
    resource_id:   r.resource_id,
    success:       r.success,
    metadata:      r.metadata,
    created_at:    r.created_at,
  });
}
function sha256Hex(s: string): string {
  return crypto.createHash("sha256").update(s, "utf8").digest("hex");
}
function makeRow(i: number, prevHash: string): AuditChainRow {
  const base = {
    id:            `row-${String(i).padStart(3, "0")}`,
    user_id:       null,
    action:        "auth.login",
    resource_type: null,
    resource_id:   null,
    success:       1,
    metadata:      "{}",
    // Millisecond-distinct + lexically sortable for i = 0..999.
    created_at:    `2026-01-01T00:00:00.${String(i).padStart(3, "0")}Z`,
  };
  return { ...base, prev_hash: prevHash, row_hash: sha256Hex(canonical(base) + prevHash) };
}
function buildChain(n: number, startPrev = GENESIS): AuditChainRow[] {
  const rows: AuditChainRow[] = [];
  let prev = startPrev;
  for (let i = 0; i < n; i++) {
    const row = makeRow(i, prev);
    rows.push(row);
    prev = row.row_hash;
  }
  return rows;
}

// Minimal DB_AUDIT mock: serves the keyset page query (.all) and the
// "any more rows past the cursor?" probe (.first) over a fixed row set.
function makeDb(rows: AuditChainRow[]) {
  const sorted = [...rows].sort((a, b) =>
    a.created_at < b.created_at ? -1
      : a.created_at > b.created_at ? 1
      : a.id < b.id ? -1
      : a.id > b.id ? 1
      : 0,
  );
  const after = (c: string, i: string) =>
    sorted.filter((r) => r.created_at > c || (r.created_at === c && r.id > i));
  return {
    prepare: (_sql: string) => ({
      bind: (...args: unknown[]) => ({
        all: async <T>(): Promise<{ results: T[] }> => {
          const [c, i, limit] = args as [string, string, number];
          return { results: after(c, i).slice(0, limit) as unknown as T[] };
        },
        first: async <T>(): Promise<T | null> => {
          const [c, i] = args as [string, string];
          return (after(c, i).length > 0 ? ({ x: 1 } as unknown as T) : null);
        },
      }),
    }),
  } as unknown as AuditIntegrityEnv["DB_AUDIT"];
}

function makeKV() {
  const store = new Map<string, string>();
  return {
    store,
    get: async (k: string) => store.get(k) ?? null,
    put: async (k: string, v: string) => { store.set(k, v); },
  };
}

function makeEnv(rows: AuditChainRow[]) {
  const kv = makeKV();
  const env = {
    DB_AUDIT:          makeDb(rows),
    KV_CACHE:          kv as unknown as AuditIntegrityEnv["KV_CACHE"],
    RESEND_API_KEY:    "re_test",
    ADMIN_ALERT_EMAIL: "admin@makeitcompound.com",
    // no R2_AUDIT  -> anchor verification/write skipped
    // no EMAIL_SEND -> alerts go via the Resend fetch path (captured below)
  } as unknown as AuditIntegrityEnv;
  return { env, kv };
}

function readMetrics(kv: ReturnType<typeof makeKV>) {
  const raw = kv.store.get("metrics:auditChainIntegrity");
  return raw ? JSON.parse(raw) : null;
}

describe("checkAuditChainIntegrity — full-window coverage", () => {
  let sentSubjects: string[];

  beforeEach(() => {
    sentSubjects = [];
    global.fetch = jest.fn(async (_url: unknown, init: unknown) => {
      const body = JSON.parse((init as { body: string }).body);
      sentSubjects.push(body.subject as string);
      return { ok: true, status: 200, text: async () => "" } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  it("walks the ENTIRE hot window across multiple pages and verifies clean", async () => {
    const { env, kv } = makeEnv(buildChain(12));
    await checkAuditChainIntegrity(env, { pageSize: 5, maxRows: 100 });

    const metrics = readMetrics(kv);
    expect(metrics.ok).toBe(true);
    expect(metrics.scanned).toBe(12);          // all 12 rows, not just the oldest page
    expect(metrics.windowComplete).toBe(true);
    expect(sentSubjects).toEqual([]);          // clean + complete -> no alert
  });

  it("detects an in-place edit of a RECENT (last-page) row — the core regression", async () => {
    const rows = buildChain(12);
    // Tamper a row that only the multi-page walk reaches: content changed, its
    // stored row_hash left stale (rule 1). With the old oldest-slice scan and a
    // small window this row would never be verified.
    rows[10] = { ...rows[10]!, action: "auth.logout" };

    const { env, kv } = makeEnv(rows);
    await checkAuditChainIntegrity(env, { pageSize: 5, maxRows: 100 });

    const metrics = readMetrics(kv);
    expect(metrics.ok).toBe(false);
    expect(metrics.windowComplete).toBe(true); // whole window scanned, tamper found
    expect(sentSubjects).toHaveLength(1);
    expect(sentSubjects[0]).toContain("integrity check FAILED");
  });

  it("fires a distinct COVERAGE alert (not a tamper alert) when the row ceiling truncates the window", async () => {
    const { env, kv } = makeEnv(buildChain(12));
    // Ceiling below the window size -> only the oldest 5 get verified.
    await checkAuditChainIntegrity(env, { pageSize: 5, maxRows: 5 });

    const metrics = readMetrics(kv);
    expect(metrics.scanned).toBe(5);
    expect(metrics.windowComplete).toBe(false);
    expect(metrics.ok).toBe(true);             // the scanned slice is intact
    expect(sentSubjects).toHaveLength(1);
    expect(sentSubjects[0]).toContain("INCOMPLETE");
    expect(sentSubjects[0]).not.toContain("integrity check FAILED");
  });

  it("dedups the coverage alert to once per day", async () => {
    const { env } = makeEnv(buildChain(12));
    await checkAuditChainIntegrity(env, { pageSize: 5, maxRows: 5 });
    await checkAuditChainIntegrity(env, { pageSize: 5, maxRows: 5 });
    expect(sentSubjects.filter((s) => s.includes("INCOMPLETE"))).toHaveLength(1);
  });

  it("handles an empty audit_log without error or alert", async () => {
    const { env, kv } = makeEnv([]);
    await checkAuditChainIntegrity(env, { pageSize: 5, maxRows: 100 });
    const metrics = readMetrics(kv);
    expect(metrics.ok).toBe(true);
    expect(metrics.scanned).toBe(0);
    expect(metrics.windowComplete).toBe(true);
    expect(sentSubjects).toEqual([]);
  });
});
