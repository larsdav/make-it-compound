/**
 * Tests for lib/notifications.ts against D1.
 *
 *   1. notify() inserts when no unread duplicate exists; returns existing id otherwise.
 *   2. listNotifications + countUnread scope by user_id.
 *   3. markRead / dismiss bind both user_id and id to prevent cross-user widening.
 */

import { createMockEnv } from "../../__mocks__/cfEnvMock";

const env = createMockEnv();

// Records every fan-out promise notify() hands to waitUntil (WebSocket push +
// FCM dispatch) so tests can assert dispatch fired vs. was skipped (NOTIF-4).
const mockWaitUntilCalls: Array<Promise<unknown>> = [];

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
  // No real Cloudflare context inside Jest — record the promise, then fall
  // through to a plain `.catch` swallow so the fire-and-forget push doesn't
  // crash the test.
  waitUntil:   (p: Promise<unknown>) => { mockWaitUntilCalls.push(p); void p.catch(() => undefined); },
}));

// The FCM fan-out has its own suite (notifications-push.test.ts) — mock it
// here so notify()'s dispatch decisions are directly observable.
jest.mock("@/lib/notifications/push", () => ({
  androidChannelForType: jest.fn(() => "account"),
  dispatchPushIfTokens:  jest.fn(() => Promise.resolve({ sent: 0, pruned: 0 })),
}));

// Record every (sql, bindings) pair so tests can assert scoping.
type Call = { sql: string; bindings: unknown[] };
const calls: Call[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  mockWaitUntilCalls.length = 0;
  const stmt = env.DB_NOTIFS._stmt;
  let lastCall: Call = { sql: "", bindings: [] };
  env.DB_NOTIFS.prepare.mockImplementation((sql: string) => {
    lastCall = { sql, bindings: [] };
    return stmt;
  });
  stmt.bind.mockImplementation((...args: unknown[]) => {
    lastCall.bindings = args;
    calls.push(lastCall);
    return stmt;
  });
  stmt.first.mockResolvedValue(null);
  stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

import { notify, notificationExists, listNotifications, countUnread, markRead, dismiss } from "@/lib/notifications";
import { dispatchPushIfTokens } from "@/lib/notifications/push";

describe("notify", () => {
  it("inserts a new row when no unread duplicate exists", async () => {
    env.DB_NOTIFS._stmt.first.mockResolvedValueOnce(null);
    const id = await notify({
      userId: "u1",
      type:   "plaid_reauth_required",
      title:  "Bank reconnect needed",
      body:   "Click to reconnect",
      actionUrl: "/app/accounts",
    });
    expect(id).not.toBeNull();
    const inserted = calls.find((c) => c.sql.includes("INSERT OR IGNORE INTO notifications"));
    expect(inserted).toBeDefined();
    expect(inserted!.bindings).toEqual(
      expect.arrayContaining(["u1", "plaid_reauth_required", "Bank reconnect needed", "Click to reconnect", "/app/accounts"]),
    );
  });

  it("returns existing id when an unread duplicate is already present", async () => {
    env.DB_NOTIFS._stmt.first.mockResolvedValueOnce({ id: "existing-id" });
    const id = await notify({ userId: "u1", type: "system", title: "x" });
    expect(id).toBe("existing-id");
    expect(calls.find((c) => c.sql.includes("INSERT OR IGNORE INTO notifications"))).toBeUndefined();
  });

  it("inserts with the deterministic id when dedupeId is supplied and unseen", async () => {
    env.DB_NOTIFS._stmt.first.mockResolvedValueOnce(null); // dedupeId lookup misses
    const id = await notify({
      userId: "u1",
      type: "spending_anomaly",
      title: "Gas up",
      dedupeId: "spend_anom_abc123",
    });
    expect(id).toBe("spend_anom_abc123");
    // Dedup uses the id-scoped lookup, not the unread-type lookup.
    const seen = calls.find((c) => c.sql.includes("WHERE user_id = ? AND id = ?"));
    expect(seen).toBeDefined();
    const inserted = calls.find((c) => c.sql.includes("INSERT OR IGNORE INTO notifications"));
    expect(inserted).toBeDefined();
    expect(inserted!.bindings[0]).toBe("spend_anom_abc123"); // id column carries the dedupeId
    expect(inserted!.bindings[1]).toBe("u1");
  });

  it("skips insert when dedupeId already exists, even if read or dismissed", async () => {
    // The id-scoped lookup ignores read_at/dismissed_at — once-ever semantics.
    env.DB_NOTIFS._stmt.first.mockResolvedValueOnce({ 1: 1 });
    const id = await notify({
      userId: "u1",
      type: "spending_anomaly",
      title: "Gas up again",
      dedupeId: "spend_anom_abc123",
    });
    expect(id).toBe("spend_anom_abc123");
    expect(calls.find((c) => c.sql.includes("INSERT OR IGNORE INTO notifications"))).toBeUndefined();
  });

  it("dedupe race: skips BOTH push dispatches when INSERT OR IGNORE wrote nothing (NOTIF-4)", async () => {
    // Two concurrent calls with the same dedupeId both miss the existence
    // check; this caller then loses the INSERT OR IGNORE race (changes: 0) —
    // it must NOT double-dispatch the WebSocket fan-out or the FCM push.
    env.DB_NOTIFS._stmt.first.mockResolvedValueOnce(null);
    env.DB_NOTIFS._stmt.run.mockResolvedValueOnce({ success: true, meta: { changes: 0 } });
    const id = await notify({
      userId: "u1",
      type: "spending_anomaly",
      title: "Gas up",
      dedupeId: "race-1",
    });
    expect(id).toBe("race-1");
    expect(mockWaitUntilCalls).toHaveLength(0);
    expect(dispatchPushIfTokens).not.toHaveBeenCalled();
  });

  it("dedupe insert that actually writes still dispatches WebSocket + FCM", async () => {
    env.DB_NOTIFS._stmt.first.mockResolvedValueOnce(null);
    // Default run mock reports changes: 1 — this caller won the insert.
    const id = await notify({
      userId: "u1",
      type: "spending_anomaly",
      title: "Gas up",
      dedupeId: "fresh-1",
    });
    expect(id).toBe("fresh-1");
    expect(mockWaitUntilCalls).toHaveLength(2); // WebSocket fan-out + FCM dispatch
    expect(dispatchPushIfTokens).toHaveBeenCalledTimes(1);
  });

  it("unread-duplicate mode keeps dispatching even when the insert reports 0 changes", async () => {
    // Without a dedupeId the id is a fresh UUID — the changes gate must not
    // apply (existing behavior pinned).
    env.DB_NOTIFS._stmt.first.mockResolvedValueOnce(null);
    env.DB_NOTIFS._stmt.run.mockResolvedValueOnce({ success: true, meta: { changes: 0 } });
    const id = await notify({ userId: "u1", type: "system", title: "x" });
    expect(id).not.toBeNull();
    expect(mockWaitUntilCalls).toHaveLength(2);
    expect(dispatchPushIfTokens).toHaveBeenCalledTimes(1);
  });

  it("returns null and does not throw when D1 errors", async () => {
    env.DB_NOTIFS._stmt.first.mockRejectedValueOnce(new Error("d1 down"));
    jest.spyOn(console, "error").mockImplementation(() => {});
    const id = await notify({ userId: "u1", type: "system", title: "x" });
    expect(id).toBeNull();
  });

  it("skips a gated type when the user has muted that channel", async () => {
    // The prefs read goes through DB_CORE; muting inapp_plaid drops the notify.
    env.DB_CORE._stmt.first.mockResolvedValueOnce({
      nudges_enabled: 1, nudge_frequency: "weekly", preferred_day: "wednesday",
      email_wins_enabled: 1, email_monthly_report_enabled: 1,
      inapp_plaid_enabled: 0, inapp_anomaly_enabled: 1,
      email_anomaly_enabled: 1, email_reauth_enabled: 1, email_bill_reminders_enabled: 1,
      newsletter_enabled: 1, product_updates_enabled: 1,
    });
    const id = await notify({ userId: "u1", type: "plaid_reauth_required", title: "Reconnect" });
    expect(id).toBeNull();
    expect(calls.find((c) => c.sql.includes("INSERT OR IGNORE INTO notifications"))).toBeUndefined();
  });

  it("ignores prefs for always-on types (system)", async () => {
    // No DB_CORE prefs read should gate a `system` notification; it inserts.
    env.DB_NOTIFS._stmt.first.mockResolvedValueOnce(null);
    const id = await notify({ userId: "u1", type: "system", title: "Heads up" });
    expect(id).not.toBeNull();
    expect(calls.find((c) => c.sql.includes("INSERT OR IGNORE INTO notifications"))).toBeDefined();
  });
});

describe("notificationExists", () => {
  it("returns true when the (user_id, dedupeId) row is present", async () => {
    env.DB_NOTIFS._stmt.first.mockResolvedValueOnce({ 1: 1 });
    const exists = await notificationExists("u1", "spend_anom_abc123");
    expect(exists).toBe(true);
    const call = calls.at(-1)!;
    expect(call.sql).toMatch(/WHERE user_id = \? AND id = \?/);
    expect(call.bindings).toEqual(["u1", "spend_anom_abc123"]);
  });

  it("returns false when no matching row exists", async () => {
    env.DB_NOTIFS._stmt.first.mockResolvedValueOnce(null);
    const exists = await notificationExists("u1", "spend_anom_missing");
    expect(exists).toBe(false);
  });
});

describe("countUnread + listNotifications", () => {
  it("scopes count by user_id and only counts unread + non-dismissed", async () => {
    env.DB_NOTIFS._stmt.first.mockResolvedValueOnce({ n: 2 });
    const n = await countUnread("u1");
    expect(n).toBe(2);
    const call = calls.at(-1)!;
    expect(call.sql).toMatch(/WHERE user_id = \? AND read_at IS NULL AND dismissed_at IS NULL/);
    expect(call.bindings).toEqual(["u1"]);
  });

  it("listNotifications scopes by user_id and excludes dismissed", async () => {
    env.DB_NOTIFS._stmt.all.mockResolvedValueOnce({
      results: [{ id: "n1", user_id: "u1", type: "system", title: "Hello", body: null, action_url: null, metadata: null, read_at: null, dismissed_at: null, created_at: "2026-05-18T00:00:00Z" }],
      meta: {},
      success: true,
    });
    const rows = await listNotifications("u1");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe("n1");
    const call = calls.at(-1)!;
    expect(call.sql).toMatch(/WHERE user_id = \? AND dismissed_at IS NULL/);
  });
});

describe("markRead", () => {
  it("scopes update to caller's user_id + id (single)", async () => {
    await markRead("u1", "n1");
    const call = calls.at(-1)!;
    expect(call.sql).toMatch(/UPDATE notifications SET read_at = \?/);
    expect(call.sql).toMatch(/WHERE user_id = \? AND id = \? AND read_at IS NULL/);
    expect(call.bindings.slice(1)).toEqual(["u1", "n1"]);
  });

  it("marks every unread row for the user when id omitted", async () => {
    await markRead("u1");
    const call = calls.at(-1)!;
    expect(call.sql).toMatch(/WHERE user_id = \? AND read_at IS NULL/);
    expect(call.sql).not.toMatch(/AND id = \?/);
    expect(call.bindings.slice(1)).toEqual(["u1"]);
  });
});

describe("dismiss", () => {
  it("scopes both user_id AND id, sets both dismissed_at and read_at", async () => {
    await dismiss("u1", "n1");
    const call = calls.at(-1)!;
    expect(call.sql).toMatch(/SET dismissed_at = \?, read_at = \?/);
    expect(call.sql).toMatch(/WHERE user_id = \? AND id = \?/);
    expect(call.bindings.slice(2)).toEqual(["u1", "n1"]);
  });
});

