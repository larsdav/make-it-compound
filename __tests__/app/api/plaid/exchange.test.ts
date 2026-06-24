/**
 * Tests for POST /api/plaid/exchange — the public-token → access-token
 * exchange that closes the Plaid Link loop.
 *
 * Security/cost invariants under test:
 *   - The Plaid access token is persisted ENCRYPTED (enc:v1:) — the
 *     plaintext token must never appear in any D1 bind.
 *   - A live-but-unpersisted Item is released at Plaid (/item/remove) when
 *     accountsGet or the persist batch fails — otherwise it's an orphan we
 *     keep paying for and whose webhooks can only dead-letter.
 *   - Re-linking the same item_id is idempotent: surface the existing row,
 *     re-trigger sync, write nothing.
 *   - Re-linking the same real-world bank (new item_id, same institution +
 *     mask) repoints existing account rows instead of duplicating them.
 *
 * Encryption is REAL here (DATA_ENCRYPTION_KEY set in beforeEach) so the
 * "token is encrypted at rest" assertion tests the actual write path.
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../__mocks__/cfEnvMock";
import { encryptAccountMask } from "@/lib/encryption";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({
  getApiUser: (...a: unknown[]) => mockGetApiUser(...a),
}));

// Plaid client — per-method controllable mocks; callPlaid just invokes.
const itemPublicTokenExchange = jest.fn();
const accountsGet             = jest.fn();
const institutionsGetById     = jest.fn();
const itemRemove              = jest.fn();
jest.mock("@/lib/plaid", () => ({
  createPlaidClient: () => ({ itemPublicTokenExchange, accountsGet, institutionsGetById, itemRemove }),
  callPlaid:         (fn: () => unknown) => fn(),
  classifyPlaidError: () => ({ userMessage: "Bank connection failed.", errorCode: "PLAID_ERROR" }),
}));

const triggerInitialSync = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/plaid/trigger-initial-sync", () => ({
  triggerInitialSync: (...a: unknown[]) => triggerInitialSync(...a),
}));

jest.mock("@/lib/audit", () => ({ auditAction: jest.fn().mockResolvedValue(undefined) }));
jest.mock("@/lib/analytics/track", () => ({ track: jest.fn() }));

// Repoint post-processing (dynamically imported in the same-bank re-link path).
// Stubbed so they don't consume the shared `.all()` mock during sequencing.
const deleteRecurringStreamsForAccounts = jest.fn().mockResolvedValue(0);
jest.mock("@/lib/plaid/recurring", () => ({
  deleteRecurringStreamsForAccounts: (...a: unknown[]) => deleteRecurringStreamsForAccounts(...a),
}));
const invalidateRecurringCaches = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/recurring", () => ({
  invalidateRecurringCaches: (...a: unknown[]) => invalidateRecurringCaches(...a),
}));
const revokePlaidItemsByInternalIds = jest.fn().mockResolvedValue({
  attempted: 1, revoked: 1, failed: 0, skippedDev: 0,
});
jest.mock("@/lib/plaid/revoke", () => ({
  revokePlaidItemsByInternalIds: (...a: unknown[]) => revokePlaidItemsByInternalIds(...a),
}));
const sendBankConnectionSuccessEmail = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/email", () => ({
  sendBankConnectionSuccessEmail: (...a: unknown[]) => sendBankConnectionSuccessEmail(...a),
}));

// Household resolution for the per-household connected-account cap. Default:
// solo user (no household) so the cap counts only this user's accounts.
const getHouseholdKey     = jest.fn().mockResolvedValue({ householdId: null });
const getHouseholdMembers = jest.fn().mockResolvedValue([]);
jest.mock("@/lib/household", () => ({
  getHouseholdKey:     (...a: unknown[]) => getHouseholdKey(...a),
  getHouseholdMembers: (...a: unknown[]) => getHouseholdMembers(...a),
}));

// ── fixtures ──────────────────────────────────────────────────────────────────

const USER = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: "u@test.com" };
const PLAINTEXT_TOKEN = "access-production-11111111-2222-3333-4444-555555555555";

const plaidAccounts = [
  {
    account_id: "plaid-acc-1",
    name:       "Everyday Checking",
    mask:       "1234",
    type:       "depository",
    subtype:    "checking",
    balances:   { current: 1523.45, available: 1500.0 },
  },
  {
    account_id: "plaid-acc-2",
    name:       "Rewards Card",
    mask:       "9876",
    type:       "credit",
    subtype:    "credit card",
    balances:   { current: 250.1, available: null },
  },
];

function post(body: unknown) {
  return import("@/app/api/plaid/exchange/route").then(({ POST }) =>
    POST(
      new NextRequest("http://localhost/api/plaid/exchange", {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
      }),
    ),
  );
}

const validBody = {
  publicToken:     "public-production-token-abc",
  institutionId:   "ins_1",
  institutionName: "Test Bank",
};

/** Every value bound to any DB_CORE statement, flattened. */
function allBinds(): unknown[] {
  return env.DB_CORE._stmt.bind.mock.calls.flat();
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.DATA_ENCRYPTION_KEY = "test-encryption-passphrase-32-chars!!";

  mockGetApiUser.mockResolvedValue(USER);
  itemPublicTokenExchange.mockResolvedValue({
    data: { access_token: PLAINTEXT_TOKEN, item_id: "plaid-item-1" },
  });
  accountsGet.mockResolvedValue({
    data: { accounts: plaidAccounts, item: { institution_id: "ins_1" } },
  });
  itemRemove.mockResolvedValue({ data: {} });

  env.DB_CORE._stmt.first.mockResolvedValue(null);                       // no existing item
  env.DB_CORE._stmt.all.mockResolvedValue({ results: [], success: true, meta: {} }); // no mask matches
  env.DB_CORE.batch.mockResolvedValue([]);

  // Default: solo user (no household) so the cap + dedup checks are no-ops.
  // clearAllMocks() does NOT reset implementations, so re-assert defaults here
  // or a household override from one test bleeds into the next.
  getHouseholdKey.mockResolvedValue({ householdId: null });
  getHouseholdMembers.mockResolvedValue([]);
});

afterEach(() => {
  delete process.env.DATA_ENCRYPTION_KEY;
});

// ── auth + validation ─────────────────────────────────────────────────────────

describe("auth and validation", () => {
  it("401 when unauthenticated — and never calls Plaid", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const res = await post(validBody);
    expect(res.status).toBe(401);
    expect(itemPublicTokenExchange).not.toHaveBeenCalled();
  });

  it("400 for a missing/too-short publicToken", async () => {
    const res = await post({ publicToken: "short" });
    expect(res.status).toBe(400);
    expect(itemPublicTokenExchange).not.toHaveBeenCalled();
  });

  it("502 with a classified code when the token exchange fails — nothing persisted", async () => {
    itemPublicTokenExchange.mockRejectedValue(new Error("INVALID_PUBLIC_TOKEN"));
    const res = await post(validBody);
    expect(res.status).toBe(502);
    expect((await res.json() as { code: string }).code).toBe("PLAID_ERROR");
    expect(env.DB_CORE.batch).not.toHaveBeenCalled();
    // No access token exists yet — nothing to release.
    expect(itemRemove).not.toHaveBeenCalled();
  });
});

// ── happy path ────────────────────────────────────────────────────────────────

describe("happy path", () => {
  it("persists the item + accounts in one atomic batch and triggers the initial sync", async () => {
    const res = await post(validBody);
    expect(res.status).toBe(200);
    const body = await res.json() as { itemId: string; accountCount: number; institutionName: string };
    expect(body.accountCount).toBe(2);
    expect(body.institutionName).toBe("Test Bank");

    // One batch containing the plaid_items insert + one statement per account.
    expect(env.DB_CORE.batch).toHaveBeenCalledTimes(1);
    expect((env.DB_CORE.batch.mock.calls[0]![0] as unknown[]).length).toBe(3);
    expect(triggerInitialSync).toHaveBeenCalledWith(env, "plaid-item-1", USER.id);
  });

  it("stores the access token encrypted — the plaintext never reaches a bind", async () => {
    await post(validBody);
    const binds = allBinds();
    expect(binds).not.toContain(PLAINTEXT_TOKEN);
    const encrypted = binds.find((b) => typeof b === "string" && b.startsWith("enc:v"));
    expect(encrypted).toBeDefined();
  });

  it("converts dollar balances to integer cents", async () => {
    await post(validBody);
    const binds = allBinds();
    expect(binds).toContain(152345); // 1523.45 current
    expect(binds).toContain(150000); // 1500.00 available
    expect(binds).toContain(25010);  // 250.10 credit balance
  });

  it("sends the connection-success email fire-and-forget", async () => {
    await post(validBody);
    await new Promise((r) => setTimeout(r, 0));
    expect(sendBankConnectionSuccessEmail).toHaveBeenCalledWith({
      email:           USER.email,
      institutionName: "Test Bank",
      accountCount:    2,
      itemId:          "plaid-item-1",
    });
  });
});

// ── idempotent re-link (same item_id) ─────────────────────────────────────────

describe("re-link of an already-linked item", () => {
  it("returns the existing row, re-triggers sync, and writes nothing", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({ id: "existing-row-id" });
    const res = await post(validBody);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ itemId: "existing-row-id", reLinked: true });
    expect(env.DB_CORE.batch).not.toHaveBeenCalled();
    expect(triggerInitialSync).toHaveBeenCalledWith(env, "plaid-item-1", USER.id);
  });
});

// ── orphaned-Item release ─────────────────────────────────────────────────────

describe("orphaned Item release", () => {
  it("releases the Item at Plaid and returns 502 when accountsGet fails", async () => {
    accountsGet.mockRejectedValue(new Error("INSTITUTION_DOWN"));
    const res = await post(validBody);
    expect(res.status).toBe(502);
    expect(itemRemove).toHaveBeenCalledWith({ access_token: PLAINTEXT_TOKEN });
    expect(env.DB_CORE.batch).not.toHaveBeenCalled();
  });

  it("releases the Item and returns 500 when the persist batch fails", async () => {
    env.DB_CORE.batch.mockRejectedValue(new Error("D1 batch failed"));
    const res = await post(validBody);
    expect(res.status).toBe(500);
    expect(itemRemove).toHaveBeenCalledWith({ access_token: PLAINTEXT_TOKEN });
    expect(triggerInitialSync).not.toHaveBeenCalled();
  });

  it("still returns the original error when the release itself also fails", async () => {
    accountsGet.mockRejectedValue(new Error("INSTITUTION_DOWN"));
    itemRemove.mockRejectedValue(new Error("remove failed too"));
    const res = await post(validBody);
    expect(res.status).toBe(502);
  });
});

// ── per-household connected-account cap ───────────────────────────────────────
//
// Plaid bills per connected account/mo, but a household shares one sub — so the
// route hard-caps total connected accounts per household. New (non-repointed)
// accounts past the cap are rejected with a stable code, and the live-but-
// unpersisted Item is released at Plaid so it doesn't orphan.
describe("household account cap", () => {
  it("rejects (403 account_cap_reached) and releases the Item when the cap is exceeded", async () => {
    // First .first() = existing-item check (null); second = the cap COUNT.
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce(null)        // no existing item
      .mockResolvedValueOnce({ n: 30 });  // household already past the default cap of 20

    const res = await post(validBody);    // would add 2 net-new accounts → 32 > 20
    expect(res.status).toBe(403);
    expect((await res.json() as { code: string }).code).toBe("account_cap_reached");
    // Nothing persisted, and the orphaned Item is released at Plaid.
    expect(env.DB_CORE.batch).not.toHaveBeenCalled();
    expect(itemRemove).toHaveBeenCalledWith({ access_token: PLAINTEXT_TOKEN });
  });

  it("allows the link when the household is under the cap", async () => {
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce(null)        // no existing item
      .mockResolvedValueOnce({ n: 5 });   // well under the cap

    const res = await post(validBody);
    expect(res.status).toBe(200);
    expect(env.DB_CORE.batch).toHaveBeenCalledTimes(1);
  });
});

// ── cross-member household de-duplication ─────────────────────────────────────
//
// A household shares a unioned read scope, so once one member connects an
// account every member already sees it. A second member linking the SAME
// account (same institution + mask) is soft-blocked: the live Item is released
// at Plaid and the route returns 409 household_duplicate. "Connect anyway"
// (confirmDuplicate=true) bypasses. Only an ALL-overlap link blocks.
describe("household duplicate de-duplication", () => {
  function householdOfTwo() {
    getHouseholdKey.mockResolvedValue({ householdId: "house-1" });
    getHouseholdMembers.mockResolvedValue([{ id: USER.id }, { id: "member-2" }]);
  }

  it("soft-blocks (409 household_duplicate) + releases the Item when another member already has both accounts", async () => {
    householdOfTwo();
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce(null)              // no existing item
      .mockResolvedValueOnce({ n: 2 })          // cap count — under cap
      .mockResolvedValueOnce({ full_name: "Pat" }); // owner name lookup
    env.DB_CORE._stmt.all
      .mockResolvedValueOnce({ success: true, meta: {}, results: [] }) // within-user existing-by-mask: none
      .mockResolvedValueOnce({ success: true, meta: {}, results: [    // other member's accounts
        { mask: encryptAccountMask("1234"), user_id: "member-2" },
        { mask: encryptAccountMask("9876"), user_id: "member-2" },
      ] });

    const res = await post(validBody);
    expect(res.status).toBe(409);
    const json = await res.json() as { code: string; duplicate?: { ownerName: string; accounts: unknown[] } };
    expect(json.code).toBe("household_duplicate");
    expect(json.duplicate?.ownerName).toBe("Pat");
    expect(json.duplicate?.accounts).toHaveLength(2);
    // Nothing persisted; the orphaned Item is released at Plaid.
    expect(env.DB_CORE.batch).not.toHaveBeenCalled();
    expect(itemRemove).toHaveBeenCalledWith({ access_token: PLAINTEXT_TOKEN });
  });

  it("proceeds when confirmDuplicate=true (Connect anyway)", async () => {
    householdOfTwo();
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce(null)       // no existing item
      .mockResolvedValueOnce({ n: 2 });  // cap count
    env.DB_CORE._stmt.all
      .mockResolvedValueOnce({ success: true, meta: {}, results: [] }); // within-user: none

    const res = await post({ ...validBody, confirmDuplicate: true });
    expect(res.status).toBe(200);
    expect(env.DB_CORE.batch).toHaveBeenCalledTimes(1);
    expect(itemRemove).not.toHaveBeenCalled();
  });

  it("proceeds when the same bank has a DIFFERENT account (mask) — not a duplicate", async () => {
    householdOfTwo();
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ n: 2 });
    env.DB_CORE._stmt.all
      .mockResolvedValueOnce({ success: true, meta: {}, results: [] })
      .mockResolvedValueOnce({ success: true, meta: {}, results: [
        { mask: encryptAccountMask("0000"), user_id: "member-2" }, // unrelated account
      ] });

    const res = await post(validBody);
    expect(res.status).toBe(200);
    expect(env.DB_CORE.batch).toHaveBeenCalledTimes(1);
  });

  it("proceeds on PARTIAL overlap — member adds a genuinely new account at the same bank", async () => {
    householdOfTwo();
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ n: 2 });
    env.DB_CORE._stmt.all
      .mockResolvedValueOnce({ success: true, meta: {}, results: [] })
      .mockResolvedValueOnce({ success: true, meta: {}, results: [
        { mask: encryptAccountMask("1234"), user_id: "member-2" }, // only the checking overlaps
      ] });

    const res = await post(validBody);
    expect(res.status).toBe(200);
    expect(env.DB_CORE.batch).toHaveBeenCalledTimes(1);
  });

  it("scopes the duplicate query to non-disconnected items of OTHER members", async () => {
    householdOfTwo();
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ n: 2 })
      .mockResolvedValueOnce({ full_name: "Pat" });
    env.DB_CORE._stmt.all
      .mockResolvedValueOnce({ success: true, meta: {}, results: [] })
      .mockResolvedValueOnce({ success: true, meta: {}, results: [
        { mask: encryptAccountMask("1234"), user_id: "member-2" },
        { mask: encryptAccountMask("9876"), user_id: "member-2" },
      ] });

    await post(validBody);
    const dedupSql = env.DB_CORE.prepare.mock.calls
      .map(([sql]: [string]) => sql)
      .find((s) => s.includes("FROM accounts a") && s.includes("a.institution_id = ?") && s.includes("JOIN plaid_items"));
    expect(dedupSql).toBeDefined();
    expect(dedupSql).toContain("status != 'disconnected'");
  });

  it("does not run a dedup query for a solo user (no other members)", async () => {
    // Default beforeEach: solo household. The within-user existing-by-mask
    // query is the ONLY accounts SELECT; no cross-member query is issued.
    const res = await post(validBody);
    expect(res.status).toBe(200);
    const dedupSelects = env.DB_CORE.prepare.mock.calls
      .map(([sql]: [string]) => sql)
      .filter((s) => s.includes("FROM accounts a") && s.includes("a.institution_id = ?"));
    // The cross-member dedup SELECT is the only one matching this shape; it must
    // not run for a solo user.
    expect(dedupSelects).toHaveLength(0);
  });
});

// ── same-bank re-link (new item_id, matching mask) ────────────────────────────

describe("mask-based account repointing", () => {
  it("repoints the existing account row (UPDATE) instead of inserting a duplicate", async () => {
    // An account at the same institution whose stored (encrypted) mask
    // decrypts to the checking account's mask "1234".
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [{ id: "old-acc-row", mask: encryptAccountMask("1234"), plaid_account_id: "old-plaid-acc" }],
    });

    const res = await post(validBody);
    expect(res.status).toBe(200);

    const sqls = env.DB_CORE.prepare.mock.calls.map(([sql]: [string]) => sql);
    const updates = sqls.filter((s) => s.includes("UPDATE accounts SET"));
    const inserts = sqls.filter((s) => s.includes("INSERT INTO accounts"));
    expect(updates).toHaveLength(1); // checking repointed
    expect(inserts).toHaveLength(1); // credit card is new
    // The repoint targets the existing row, scoped to the session user.
    const binds = allBinds();
    expect(binds).toContain("old-acc-row");
    // is_manual is cleared in SQL so a previously-detached account resumes syncing.
    expect(updates[0]).toContain("is_manual               = 0");
  });
});

// ── zombie-Item revocation on same-bank re-link (2026-06-22 leak fix) ──────────
//
// When a user retries Link, each attempt mints a NEW Plaid item_id. The
// matching account rows get repointed onto the newest Item, leaving the prior
// Item with zero accounts but status='active' and a live access token — a
// billable, webhook-firing zombie. The route must revoke any Item the repoint
// FULLY vacated, and must NOT touch an Item that still owns accounts.
describe("vacated zombie-Item revocation", () => {
  function maskRow(plaidItemId: string) {
    return {
      success: true, meta: {},
      results: [{
        id: "old-acc-row",
        mask: encryptAccountMask("1234"),
        plaid_account_id: "old-plaid-acc",
        plaid_item_id: plaidItemId,
      }],
    };
  }

  it("revokes the prior Item once the repoint leaves it with zero accounts", async () => {
    env.DB_CORE._stmt.all
      .mockResolvedValueOnce(maskRow("zombie-item-id"))             // existing-by-mask lookup
      .mockResolvedValueOnce({ success: true, meta: {},            // empties: zombie now has 0 accounts
        results: [{ id: "zombie-item-id" }] });

    const res = await post(validBody);
    expect(res.status).toBe(200);
    expect(revokePlaidItemsByInternalIds).toHaveBeenCalledWith(
      USER.id, ["zombie-item-id"], "relink_superseded",
    );
  });

  it("does NOT revoke a prior Item that still owns accounts (partial-overlap re-link)", async () => {
    env.DB_CORE._stmt.all
      .mockResolvedValueOnce(maskRow("still-live-item"))           // existing-by-mask lookup
      .mockResolvedValueOnce({ success: true, meta: {}, results: [] }); // empties: none are empty

    const res = await post(validBody);
    expect(res.status).toBe(200);
    expect(revokePlaidItemsByInternalIds).not.toHaveBeenCalled();
  });

  it("revokes nothing on a first-time link (no repoint)", async () => {
    // Default beforeEach: no mask matches → all accounts inserted fresh.
    const res = await post(validBody);
    expect(res.status).toBe(200);
    expect(revokePlaidItemsByInternalIds).not.toHaveBeenCalled();
  });
});
