/**
 * Tests for src/workers/cron/stale-items.ts's 2026-07-10 perf-audit fix:
 * a KV-persisted cross-run cursor + a per-run candidate cap + batched
 * non-audit D1 writes. Before this fix the scan always restarted from
 * cursor="" ordered by item_id with no per-run ceiling — once ≥~300-500
 * stale items existed, one run could exceed the consumer worker's
 * ~1,000-subrequest ceiling, and because it always restarted at the same
 * low-item_id rows, the SAME candidates failed at the same point every
 * week while the rest of the backlog was never reached.
 *
 * crons-fixes.test.ts (#23) already covers per-user error isolation within
 * a page; these tests cover the NEW cursor/cap/batch behavior specifically.
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

jest.mock("@/lib/audit-core", () => ({
  insertAuditRowWithEnv: jest.fn().mockResolvedValue(undefined),
}));

import { insertAuditRowWithEnv } from "@/lib/audit-core";
import { runStaleItemDetector } from "@/src/workers/cron/stale-items";

const DAY_MS = 24 * 60 * 60 * 1000;
const idle25d = new Date(Date.now() - 25 * DAY_MS).toISOString(); // -> "reengage"
const idle70d = new Date(Date.now() - 70 * DAY_MS).toISOString(); // -> "surface"

function candidate(itemId: string, lastActiveIso: string) {
  return { user_id: `u-${itemId}`, last_active_at: lastActiveIso, plaid_item_id: itemId, subscription_status: "active" };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe("runStaleItemDetector — resumable KV cursor", () => {
  it("starts from cursor='' when no cursor is stored yet", async () => {
    const env = createMockEnv();
    (env.KV_CACHE.get as jest.Mock).mockResolvedValue(null);
    env.DB_CORE._stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });

    await runStaleItemDetector(env as never);

    const [, cursorBind] = env.DB_CORE._stmt.bind.mock.calls[0];
    expect(cursorBind).toBe("");
  });

  it("resumes from the persisted cursor on the next run", async () => {
    const env = createMockEnv();
    (env.KV_CACHE.get as jest.Mock).mockResolvedValue("item-500");
    env.DB_CORE._stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });

    await runStaleItemDetector(env as never);

    const [, cursorBind] = env.DB_CORE._stmt.bind.mock.calls[0];
    expect(cursorBind).toBe("item-500");
  });

  it("wraps the cursor back to '' once a run reaches the end of the eligible set (short page)", async () => {
    const env = createMockEnv();
    (env.KV_CACHE.get as jest.Mock).mockResolvedValue("item-100");
    // Fewer rows than the requested limit -> natural end of the keyset.
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [candidate("item-101", idle25d)],
      meta: {}, success: true,
    });

    await runStaleItemDetector(env as never);

    expect(env.KV_CACHE.put).toHaveBeenCalledWith("cron:stale_items:cursor", "");
  });

  it("persists the LAST-PROCESSED item_id (not '') when the per-run cap truncates before the end", async () => {
    const env = createMockEnv();
    (env.KV_CACHE.get as jest.Mock).mockResolvedValue(null);
    // Exactly MAX_CANDIDATES_PER_RUN (200) rows on the first page -> the cap
    // is hit with (as far as this run can tell) more possibly remaining.
    const rows = Array.from({ length: 200 }, (_, i) => candidate(`item-${String(i).padStart(4, "0")}`, idle25d));
    env.DB_CORE._stmt.all.mockResolvedValue({ results: rows, meta: {}, success: true });
    env.EMAIL_QUEUE.send.mockResolvedValue(undefined);

    await runStaleItemDetector(env as never);

    expect(env.KV_CACHE.put).toHaveBeenCalledWith("cron:stale_items:cursor", "item-0199");
    // Only ONE page was fetched (the cap stopped further paging within this run).
    expect(env.DB_CORE._stmt.all).toHaveBeenCalledTimes(1);
  });

  it("falls back to cursor='' every run when KV_CACHE is unbound (best-effort, still correct)", async () => {
    const env = createMockEnv();
    const withoutKv = { ...env, KV_CACHE: undefined };
    env.DB_CORE._stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });

    await expect(runStaleItemDetector(withoutKv as never)).resolves.toBeUndefined();
    const [, cursorBind] = env.DB_CORE._stmt.bind.mock.calls[0];
    expect(cursorBind).toBe("");
  });
});

describe("runStaleItemDetector — batched non-audit D1 writes", () => {
  it("issues ONE DB_CORE.batch() call per page covering every candidate's write, not one .run() per candidate", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [candidate("item-a", idle25d), candidate("item-b", idle70d)], // reengage + surface
      meta: {}, success: true,
    });
    env.DB_CORE._stmt.first.mockResolvedValue(null); // alreadyReengagedRecently -> false
    env.EMAIL_QUEUE.send.mockResolvedValue(undefined);

    await runStaleItemDetector(env as never);

    // Both decisions produce a write (reengage's notification_log insert,
    // surface's plaid_orphaned_items insert) — batched into one call.
    expect(env.DB_CORE.batch).toHaveBeenCalledTimes(1);
    expect(env.DB_CORE.batch.mock.calls[0][0]).toHaveLength(2);
    // No individual .run() calls for those writes.
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  });

  it("skips the batch call entirely when a page produces zero writes (e.g. all 'warn' decisions)", async () => {
    const env = createMockEnv();
    const idle45d = new Date(Date.now() - 45 * DAY_MS).toISOString(); // -> "warn" (no D1 write)
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [candidate("item-a", idle45d)],
      meta: {}, success: true,
    });
    env.EMAIL_QUEUE.send.mockResolvedValue(undefined);

    await runStaleItemDetector(env as never);

    expect(env.DB_CORE.batch).not.toHaveBeenCalled();
    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: "bank_disconnect_warning", reason: "inactive" }),
    );
  });

  it("omits the write for a reengage candidate already reengaged recently (dedup), but still processes the rest of the page", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [candidate("item-a", idle25d), candidate("item-b", idle25d)],
      meta: {}, success: true,
    });
    // First alreadyReengagedRecently -> true (dedup skip), second -> false.
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ hit: 1 })
      .mockResolvedValueOnce(null);
    env.EMAIL_QUEUE.send.mockResolvedValue(undefined);

    await runStaleItemDetector(env as never);

    // item-a sent no email (deduped before EMAIL_QUEUE.send); item-b did.
    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(1);
    // Only item-b produced a write.
    expect(env.DB_CORE.batch).toHaveBeenCalledTimes(1);
    expect(env.DB_CORE.batch.mock.calls[0][0]).toHaveLength(1);
  });
});

describe("runStaleItemDetector — hash-chained audit writes stay sequential", () => {
  it("writes one audit row per successfully-decided candidate, never batched with the D1 writes", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [candidate("item-a", idle25d), candidate("item-b", idle70d)],
      meta: {}, success: true,
    });
    env.DB_CORE._stmt.first.mockResolvedValue(null);
    env.EMAIL_QUEUE.send.mockResolvedValue(undefined);

    await runStaleItemDetector(env as never);

    expect(insertAuditRowWithEnv).toHaveBeenCalledTimes(2);
    // The audit action name is stable — cost-alert/admin tooling greps for it.
    expect((insertAuditRowWithEnv as jest.Mock).mock.calls[0][1]).toMatchObject({
      action: "stale_item.decision",
    });
  });

  it("processes candidates in order — a candidate's audit write completes before the next candidate's send starts", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [candidate("item-a", idle25d), candidate("item-b", idle25d)],
      meta: {}, success: true,
    });
    env.DB_CORE._stmt.first.mockResolvedValue(null);

    const order: string[] = [];
    env.EMAIL_QUEUE.send.mockImplementation(async (msg: { userId: string }) => {
      order.push(`send:${msg.userId}`);
    });
    (insertAuditRowWithEnv as jest.Mock).mockImplementation(async (_db: unknown, entry: { userId: string }) => {
      order.push(`audit:${entry.userId}`);
    });

    await runStaleItemDetector(env as never);

    expect(order).toEqual(["send:u-item-a", "audit:u-item-a", "send:u-item-b", "audit:u-item-b"]);
  });
});
