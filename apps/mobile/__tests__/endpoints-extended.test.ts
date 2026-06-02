/**
 * Cover the additional endpoint helpers added beyond the v1 set —
 * accounts CRUD, goals/debts CRUD, budgets, household, plaid, stripe.
 */

jest.mock("expo-constants", () => ({
  __esModule: true,
  default: { expoConfig: { extra: {
    apiBaseUrl: "https://test", supabaseUrl: "https://x.supabase.co", supabaseAnonKey: "k",
  } } },
}));
jest.mock("react-native-url-polyfill/auto", () => ({}));
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true, default: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() },
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn(),
}));
jest.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getSession: jest.fn(), setSession: jest.fn() } }),
}));

const mockApi = jest.fn();
jest.mock("@/api/client", () => ({
  api: (...args: unknown[]) => mockApi(...args),
  ApiError: class extends Error {},
}));

import {
  createAccount, updateAccount, renameAccount, deleteAccount,
  createGoal, updateGoal, deleteGoal, contributeToGoal, applyRoundupToGoal,
  createDebt, updateDebt, deleteDebt,
  getBudgets, upsertBudgets, coverFromCategory, copyLastMonthBudget, deleteBudget,
  listCategories, createCategory, updateCategory,
  listRecurring,
  listNotifications, markNotificationRead, dismissNotification, getNotificationToken,
  getNotificationPreferences, updateNotificationPreferences,
  getProfile, updateProfile, getHousehold, inviteToHousehold, removeHouseholdMember,
  createPlaidLinkToken, exchangePlaidPublicToken, refreshPlaidBalance,
  createStripeCheckout, createStripePortal,
  upsertNetWorthSnapshot,
} from "@/api/endpoints";

beforeEach(() => { mockApi.mockReset(); mockApi.mockResolvedValue(undefined); });

describe("accounts endpoints", () => {
  it("createAccount POSTs to /api/accounts", async () => {
    await createAccount({ name: "A", type: "depository", subtype: "checking", currentBalance: "100.00" });
    expect(mockApi).toHaveBeenCalledWith("/api/accounts", expect.objectContaining({ method: "POST" }));
  });
  it("renameAccount PATCHes only the name field", async () => {
    await renameAccount("a1", "Hi");
    expect(mockApi).toHaveBeenCalledWith("/api/accounts/a1", { method: "PATCH", body: { name: "Hi" } });
  });
  it("updateAccount PATCHes the full body", async () => {
    await updateAccount("a1", { name: "A", type: "depository", subtype: "checking", currentBalance: "1.00" });
    expect(mockApi.mock.calls[0]![0]).toBe("/api/accounts/a1");
    expect((mockApi.mock.calls[0]![1] as { method: string }).method).toBe("PATCH");
  });
  it("deleteAccount DELETEs", async () => {
    await deleteAccount("a1");
    expect(mockApi).toHaveBeenCalledWith("/api/accounts/a1", { method: "DELETE" });
  });
});

describe("goals endpoints", () => {
  it("createGoal POSTs the body", async () => {
    await createGoal({ title: "X", targetAmount: 1000 });
    expect(mockApi.mock.calls[0]![0]).toBe("/api/goals");
  });
  it("updateGoal PATCHes to /api/goals/[id]", async () => {
    await updateGoal("g1", { targetAmount: 50 });
    expect(mockApi).toHaveBeenCalledWith("/api/goals/g1", { method: "PATCH", body: { targetAmount: 50 } });
  });
  it("deleteGoal DELETEs", async () => {
    await deleteGoal("g1");
    expect(mockApi).toHaveBeenCalledWith("/api/goals/g1", { method: "DELETE" });
  });
  it("contributeToGoal POSTs to /contribute with amount in cents", async () => {
    await contributeToGoal("g1", 500, "bonus");
    expect(mockApi).toHaveBeenCalledWith("/api/goals/g1/contribute", { method: "POST", body: { amount: 500, note: "bonus" } });
  });
  it("applyRoundupToGoal POSTs to /roundup", async () => {
    await applyRoundupToGoal("g1", 250);
    expect(mockApi).toHaveBeenCalledWith("/api/goals/g1/roundup", { method: "POST", body: { amountCents: 250 } });
  });
});

describe("debts endpoints", () => {
  it("createDebt POSTs", async () => {
    await createDebt({
      name: "CC", type: "credit_card", balanceCents: 100000,
      originalBalanceCents: 100000, aprBasisPoints: 2299, minPaymentCents: 5000,
    });
    expect(mockApi.mock.calls[0]![0]).toBe("/api/debts");
  });
  it("updateDebt PATCHes", async () => {
    await updateDebt("d1", { balanceCents: 0 });
    expect(mockApi).toHaveBeenCalledWith("/api/debts/d1", { method: "PATCH", body: { balanceCents: 0 } });
  });
  it("deleteDebt DELETEs", async () => {
    await deleteDebt("d1");
    expect(mockApi).toHaveBeenCalledWith("/api/debts/d1", { method: "DELETE" });
  });
});

describe("budgets endpoints", () => {
  it("getBudgets GETs with month", async () => {
    await getBudgets("2026-05-01");
    expect(mockApi).toHaveBeenCalledWith("/api/budget?month=2026-05-01");
  });
  it("upsertBudgets PUTs an items wrapper", async () => {
    await upsertBudgets([{ categoryId: "c1", month: "2026-05-01", amountCents: 500 }]);
    expect(mockApi).toHaveBeenCalledWith("/api/budget", { method: "PUT", body: { items: [{ categoryId: "c1", month: "2026-05-01", amountCents: 500 }] } });
  });
  it("coverFromCategory POSTs", async () => {
    await coverFromCategory({ month: "2026-05-01", fromCategoryId: "a", toCategoryId: "b", amountCents: 100 });
    expect(mockApi.mock.calls[0]![0]).toBe("/api/budget/cover");
  });
  it("copyLastMonthBudget POSTs the destination month", async () => {
    await copyLastMonthBudget("2026-05-01");
    expect(mockApi).toHaveBeenCalledWith("/api/budget/copy-last-month", { method: "POST", body: { month: "2026-05-01" } });
  });
  it("deleteBudget DELETEs", async () => {
    await deleteBudget("b1");
    expect(mockApi).toHaveBeenCalledWith("/api/budget/b1", { method: "DELETE" });
  });
});

describe("categories endpoints", () => {
  it("listCategories with includeArchived=true appends ?includeArchived=1", async () => {
    await listCategories(true);
    expect(mockApi).toHaveBeenCalledWith("/api/categories?includeArchived=1");
  });
  it("listCategories default omits the param", async () => {
    await listCategories();
    expect(mockApi).toHaveBeenCalledWith("/api/categories");
  });
  it("createCategory POSTs", async () => {
    await createCategory({ name: "Food" });
    expect(mockApi.mock.calls[0]![0]).toBe("/api/categories");
  });
  it("updateCategory PATCHes by id", async () => {
    await updateCategory("c1", { archived: true });
    expect(mockApi).toHaveBeenCalledWith("/api/categories/c1", { method: "PATCH", body: { archived: true } });
  });
});

describe("notifications endpoints", () => {
  it("listNotifications GETs the index", async () => {
    await listNotifications();
    expect(mockApi).toHaveBeenCalledWith("/api/notifications");
  });
  it("markNotificationRead(id) PATCHes with body { id }", async () => {
    await markNotificationRead("n1");
    expect(mockApi).toHaveBeenCalledWith("/api/notifications", { method: "PATCH", body: { id: "n1" } });
  });
  it("markNotificationRead() no-arg PATCHes with empty body (mark-all)", async () => {
    await markNotificationRead();
    expect(mockApi).toHaveBeenCalledWith("/api/notifications", { method: "PATCH", body: {} });
  });
  it("dismissNotification DELETEs the resource", async () => {
    await dismissNotification("n1");
    expect(mockApi).toHaveBeenCalledWith("/api/notifications/n1", { method: "DELETE" });
  });
  it("getNotificationToken GETs", async () => {
    await getNotificationToken();
    expect(mockApi).toHaveBeenCalledWith("/api/notifications/token");
  });
  it("getNotificationPreferences GETs", async () => {
    await getNotificationPreferences();
    expect(mockApi).toHaveBeenCalledWith("/api/notifications/preferences");
  });
  it("updateNotificationPreferences PATCHes", async () => {
    await updateNotificationPreferences({ nudgesEnabled: false });
    expect(mockApi).toHaveBeenCalledWith("/api/notifications/preferences", { method: "PATCH", body: { nudgesEnabled: false } });
  });
});

describe("profile / household endpoints", () => {
  it("getProfile GETs", async () => { await getProfile(); expect(mockApi).toHaveBeenCalledWith("/api/profile"); });
  it("updateProfile PATCHes", async () => {
    await updateProfile({ fullName: "X" });
    expect(mockApi).toHaveBeenCalledWith("/api/profile", { method: "PATCH", body: { fullName: "X" } });
  });
  it("getHousehold GETs", async () => { await getHousehold(); expect(mockApi).toHaveBeenCalledWith("/api/household"); });
  it("inviteToHousehold POSTs the email", async () => {
    await inviteToHousehold("p@example.com");
    expect(mockApi).toHaveBeenCalledWith("/api/household/invite", { method: "POST", body: { email: "p@example.com" } });
  });
  it("removeHouseholdMember DELETEs with memberId in the body", async () => {
    await removeHouseholdMember("u1");
    expect(mockApi).toHaveBeenCalledWith("/api/household/members", { method: "DELETE", body: { memberId: "u1" } });
  });
});

describe("plaid + stripe endpoints", () => {
  it("createPlaidLinkToken POSTs with empty body", async () => {
    await createPlaidLinkToken();
    expect(mockApi).toHaveBeenCalledWith("/api/plaid/link-token/create", { method: "POST", body: {} });
  });
  it("exchangePlaidPublicToken POSTs publicToken + metadata", async () => {
    await exchangePlaidPublicToken("public-sandbox-...", { institution: { name: "Chase" } });
    expect(mockApi).toHaveBeenCalledWith(
      "/api/plaid/exchange",
      { method: "POST", body: { publicToken: "public-sandbox-...", metadata: { institution: { name: "Chase" } } } },
    );
  });
  it("refreshPlaidBalance POSTs", async () => {
    await refreshPlaidBalance("item-1");
    expect(mockApi).toHaveBeenCalledWith("/api/plaid/refresh-balance", { method: "POST", body: { itemId: "item-1" } });
  });
  it("createStripeCheckout POSTs the plan", async () => {
    await createStripeCheckout("monthly");
    expect(mockApi).toHaveBeenCalledWith("/api/stripe/checkout", { method: "POST", body: { plan: "monthly" } });
  });
  it("createStripePortal POSTs no body", async () => {
    await createStripePortal();
    expect(mockApi).toHaveBeenCalledWith("/api/stripe/portal", { method: "POST" });
  });
});

describe("misc", () => {
  it("listRecurring GETs", async () => {
    await listRecurring();
    expect(mockApi).toHaveBeenCalledWith("/api/insights/recurring");
  });
  it("upsertNetWorthSnapshot POSTs", async () => {
    await upsertNetWorthSnapshot({ netWorthCents: 1000, assetsCents: 1500, debtsCents: 500 });
    expect(mockApi.mock.calls[0]![0]).toBe("/api/net-worth/snapshot");
  });
});
