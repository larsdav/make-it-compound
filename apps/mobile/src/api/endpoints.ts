/**
 * Thin typed wrappers around the api() client. One function per logical
 * REST endpoint. The query-key catalog in queryClient.ts pairs with this.
 */

import { api, apiText, apiBinaryBase64 } from "./client";
import type {
  MonthlyReport,
  MonthlyReportsResponse,
  AccountsResponse,
  BootResponse,
  Category,
  FlowRole,
  GoalType,
  GoalsResponse,
  GoalDetail,
  DebtPayoffStrategy,
  DebtsResponse,
  DebtDetail,
  BudgetsResponse,
  RecurringResponse,
  NotificationsResponse,
  NotificationPreferences,
  HouseholdResponse,
  ProfileResponse,
  Transaction,
  TransactionsResponse,
  TransactionFilters,
  PlaidLinkTokenResponse,
  VersionResponse,
  WealthBuildingResponse,
  NetWorthMilestoneResponse,
  CoachMessagesResponse,
  CoachMessageSendResponse,
} from "./types";

// ── Mobile-only ────────────────────────────────────────────────────────────

export const boot = (): Promise<BootResponse> =>
  api<BootResponse>("/api/mobile/boot");

export const checkVersion = (platform: "ios" | "android", version?: string): Promise<VersionResponse> => {
  const params = new URLSearchParams({ platform });
  if (version) params.set("version", version);
  return api<VersionResponse>(`/api/mobile/version?${params.toString()}`, { unauthed: true });
};

export const registerDevice = (body: {
  platform: "ios" | "android";
  token:    string;
  appVersion?: string;
}): Promise<{ ok: true }> =>
  api("/api/devices/register", { method: "POST", body });

export const unregisterDevice = (token: string): Promise<{ ok: true }> =>
  api("/api/devices/unregister", { method: "POST", body: { token } });

// ── Accounts ────────────────────────────────────────────────────────────────

export const listAccounts = (): Promise<AccountsResponse> =>
  api<AccountsResponse>("/api/accounts");

export const createAccount = (input: {
  name:              string;
  institutionName?:  string;
  mask?:             string;
  type:              string;
  subtype:           string;
  currentBalance:    string;
  availableBalance?: string;
}): Promise<{ id: string }> =>
  api("/api/accounts", { method: "POST", body: input });

export const updateAccount = (id: string, input: Parameters<typeof createAccount>[0]) =>
  api(`/api/accounts/${id}`, { method: "PATCH", body: input });

export const renameAccount = (id: string, name: string) =>
  api(`/api/accounts/${id}`, { method: "PATCH", body: { name } });

export const deleteAccount = (id: string) =>
  api(`/api/accounts/${id}`, { method: "DELETE" });

// ── Transactions ───────────────────────────────────────────────────────────

export const listTransactions = (params: TransactionFilters = {}): Promise<TransactionsResponse> => {
  const qs = new URLSearchParams();
  if (params.limit)      qs.set("limit",       String(params.limit));
  if (params.cursor)     qs.set("cursor",      params.cursor);
  if (params.from)       qs.set("from",        params.from);
  if (params.to)         qs.set("to",          params.to);
  if (params.accountId)  qs.set("account_id",  params.accountId);
  if (params.categoryId) qs.set("category_id", params.categoryId);
  if (params.q)          qs.set("q",           params.q);
  const tail = qs.toString();
  return api<TransactionsResponse>(`/api/transactions${tail ? "?" + tail : ""}`);
};

export const getTransaction = (id: string): Promise<Transaction> =>
  api(`/api/transactions/${id}`);

export const updateTransactionCategory = (id: string, categoryId: string | null) =>
  api<Transaction>(`/api/transactions/${id}`, { method: "PATCH", body: { categoryId } });

export const updateTransactionNote = (id: string, notes: string) =>
  api<Transaction>(`/api/transactions/${id}`, { method: "PATCH", body: { notes } });

export const createTransaction = (input: {
  date: string; name: string; amount: string; accountId: string;
  categoryId?: string | null; notes?: string; isIncome?: boolean;
}): Promise<{ id: string }> =>
  api("/api/transactions", { method: "POST", body: input });

export const deleteTransaction = (id: string) =>
  api(`/api/transactions/${id}`, { method: "DELETE" });

export const bulkCategorize = (ids: string[], categoryId: string | null) =>
  api("/api/transactions/bulk", { method: "POST", body: { op: "categorize", ids, categoryId } });

export const bulkDelete = (ids: string[]) =>
  api("/api/transactions/bulk", { method: "POST", body: { op: "delete", ids } });

/** Fetch the CSV export as a string. The wrapper handles bearer auth. */
export const exportTransactionsCsv = async (params: {
  from?: string; to?: string; month?: string;
} = {}): Promise<string> => {
  const qs = new URLSearchParams();
  if (params.from)  qs.set("from",  params.from);
  if (params.to)    qs.set("to",    params.to);
  if (params.month) qs.set("month", params.month);
  // The api() client returns parsed JSON for text-bodies — we want the
  // raw CSV, so call api() with the "Accept: text/csv" header and
  // bypass JSON.parse by tagging the result type as string.
  const { rawText } = await apiText(`/api/transactions/export${qs.toString() ? "?" + qs.toString() : ""}`);
  return rawText;
};

// ── Categories ─────────────────────────────────────────────────────────────

export const listCategories = (includeArchived = false): Promise<{ categories: Category[] }> => {
  const tail = includeArchived ? "?includeArchived=1" : "";
  return api(`/api/categories${tail}`);
};

// `flowRole` ('saving' | 'investing' | 'debt_paydown' | null) is the wealth-building
// reporting tag (lib/categories/flow-role on the server). The server forces
// kind='transfer' whenever a flowRole is set, so the client need not send `kind`
// alongside it — but `kind` is accepted for the explicit Expense/Income/Transfer
// type toggle. Mirrors the web CategoriesManager + the /api/categories contract.
export const createCategory = (input: {
  name: string;
  icon?: string;
  isIncome?: boolean;
  kind?: "expense" | "income" | "transfer";
  flowRole?: FlowRole | null;
}) =>
  api<{ id: string }>("/api/categories", { method: "POST", body: input });

export const updateCategory = (
  id: string,
  input: {
    name?: string;
    icon?: string | null;
    color?: string | null;
    isIncome?: boolean;
    archived?: boolean;
    flowRole?: FlowRole | null;
  },
) =>
  api(`/api/categories/${id}`, { method: "PATCH", body: input });

// ── Wealth-building ──────────────────────────────────────────────────────────

/** "Money moved toward your future" — saving + investing transfer rollup over
 *  the last `months` (~30-day) window. Mirrors the web dashboard card; the web
 *  default is months=1. Returns zeros when nothing was tagged (card hides). */
export const getWealthBuilding = (months = 1): Promise<WealthBuildingResponse> =>
  api(`/api/wealth-building?months=${months}`);

// ── Budgets ────────────────────────────────────────────────────────────────

export const getBudgets = (month: string): Promise<BudgetsResponse> =>
  api(`/api/budget?month=${month}`);

export const upsertBudgets = (items: Array<{ categoryId: string; month: string; amountCents: number }>) =>
  api("/api/budget", { method: "PUT", body: { items } });

export const coverFromCategory = (input: {
  month:          string;
  fromCategoryId: string;
  toCategoryId:   string;
  amountCents:    number;
  note?:          string;
}) =>
  api<{ id: string }>("/api/budget/cover", { method: "POST", body: input });

export const copyLastMonthBudget = (month: string) =>
  api<{ sourceMonth: string; destMonth: string; copied: number }>(
    "/api/budget/copy-last-month",
    { method: "POST", body: { month } },
  );

export const deleteBudget = (id: string) =>
  api(`/api/budget/${id}`, { method: "DELETE" });

// ── Goals ──────────────────────────────────────────────────────────────────

/** Matches schemas/domain/goals.goalCreateSchema (amounts in cents). */
export interface GoalInput {
  title:            string;
  type?:            GoalType;
  emoji?:           string | null;
  targetAmount:     number;          // cents
  targetDate?:      string | null;   // YYYY-MM-DD
  color?:           string;          // #RRGGBB
  isFamilyVisible?: boolean;
  accountId?:       string | null;   // optional linked account
}

export const listGoals = (): Promise<GoalsResponse> =>
  api("/api/goals");

export const getGoal = (id: string): Promise<GoalDetail> =>
  api(`/api/goals/${id}`);

export const createGoal = (input: GoalInput) =>
  api<{ id: string }>("/api/goals", { method: "POST", body: input });

/** Partial update — the server route is PATCH (goalPatchSchema). */
export const updateGoal = (id: string, input: Partial<GoalInput>) =>
  api(`/api/goals/${id}`, { method: "PATCH", body: input });

export const deleteGoal = (id: string) =>
  api(`/api/goals/${id}`, { method: "DELETE" });

export const contributeToGoal = (id: string, amount: number, note?: string) =>
  api<{ contributionId: string; newTotal: number; completed: boolean }>(
    `/api/goals/${id}/contribute`,
    { method: "POST", body: { amount, note } },
  );

export const applyRoundupToGoal = (id: string, amountCents: number) =>
  api<{ completed: boolean; newTotal: number }>(`/api/goals/${id}/roundup`, {
    method: "POST", body: { amountCents },
  });

// ── Debts ──────────────────────────────────────────────────────────────────

/** Matches the server createSchema in app/api/debts/route.ts (amounts in cents). */
export interface DebtInput {
  name:                 string;
  type:                 string;
  balanceCents:         number;
  originalBalanceCents: number;
  aprBasisPoints:       number;
  minPaymentCents:      number;
  payoffStrategy?:      DebtPayoffStrategy;
  accountId?:           string | null;
}

export const listDebts = (): Promise<DebtsResponse> =>
  api("/api/debts");

export const getDebt = (id: string): Promise<DebtDetail> =>
  api(`/api/debts/${id}`);

export const createDebt = (input: DebtInput) =>
  api<{ id: string }>("/api/debts", { method: "POST", body: input });

/** Partial update — the server route is PATCH (debts/[id]/route.ts). */
export const updateDebt = (id: string, input: Partial<DebtInput>) =>
  api(`/api/debts/${id}`, { method: "PATCH", body: input });

export const deleteDebt = (id: string) =>
  api(`/api/debts/${id}`, { method: "DELETE" });

// ── Recurring / Subscriptions ──────────────────────────────────────────────

export const listRecurring = (): Promise<RecurringResponse> =>
  api("/api/insights/recurring");

// ── Net-worth milestone ─────────────────────────────────────────────────────

export const getNetWorthMilestone = (): Promise<NetWorthMilestoneResponse> =>
  api("/api/milestones/net-worth");

export const dismissNetWorthMilestone = (key: string) =>
  api(`/api/milestones/net-worth?key=${encodeURIComponent(key)}`, { method: "DELETE" });

// ── Notifications ──────────────────────────────────────────────────────────

export const listNotifications = (): Promise<NotificationsResponse> =>
  api("/api/notifications");

export const markNotificationRead = (id?: string) =>
  api("/api/notifications", { method: "PATCH", body: id ? { id } : {} });

export const dismissNotification = (id: string) =>
  api(`/api/notifications/${id}`, { method: "DELETE" });

export const getNotificationToken = (): Promise<{ token: string; wsUrl: string; expiresInSeconds: number }> =>
  api("/api/notifications/token");

export const getNotificationPreferences = (): Promise<NotificationPreferences> =>
  api("/api/notifications/preferences");

export const updateNotificationPreferences = (input: Partial<NotificationPreferences>) =>
  api<NotificationPreferences>("/api/notifications/preferences", { method: "PATCH", body: input });

// ── Profile / Household ────────────────────────────────────────────────────

export const getProfile = (): Promise<ProfileResponse> =>
  api("/api/profile");

export const updateProfile = (input: {
  fullName?: string;
  householdSize?: number;
  monthlyIncomeCents?: number;
  pretax401kCents?: number | null;
  pretaxMatchCents?: number | null;
  pretaxHsaCents?: number | null;
  grossIncomeCents?: number | null;
}) =>
  api("/api/profile", { method: "PATCH", body: input });

export const getHousehold = (): Promise<HouseholdResponse> =>
  api("/api/household");

export const inviteToHousehold = (email: string) =>
  api("/api/household/invite", { method: "POST", body: { email } });

export const removeHouseholdMember = (userId: string) =>
  api("/api/household/members", { method: "DELETE", body: { memberId: userId } });

// ── Plaid ──────────────────────────────────────────────────────────────────

export const createPlaidLinkToken = (
  // mode "reauth" reconnects a broken Item; "manage" opens Account Select so
  // the user can add/remove individual accounts. Both require `itemId`.
  opts?: { mode?: "create" | "reauth" | "manage"; itemId?: string },
): Promise<PlaidLinkTokenResponse> =>
  api("/api/plaid/link-token/create", {
    method: "POST",
    body: opts?.mode && opts.mode !== "create"
      ? { mode: opts.mode, itemId: opts.itemId }
      : {},
  });

export const exchangePlaidPublicToken = (publicToken: string, metadata: unknown) =>
  api("/api/plaid/exchange", { method: "POST", body: { publicToken, metadata } });

/** Account detached by Account Select (manage mode). */
export interface PlaidRemovedAccount {
  id: string;
  name: string;
  mask: string | null;
  transactionCount: number;
}

/**
 * After the user edits account selection in Plaid Link (manage mode), reconcile
 * our rows against Plaid. Accounts Plaid no longer reports are detached to
 * frozen manual accounts and returned here with their transaction counts, so
 * the caller can offer to delete the transactions (= DELETE /api/accounts/:id).
 */
export const reconcilePlaidAccounts = (
  itemId: string,
): Promise<{ removed: PlaidRemovedAccount[] }> =>
  api(`/api/plaid/items/${itemId}/reconcile-accounts`, { method: "POST" });

// ── Stripe ─────────────────────────────────────────────────────────────────

export const createStripeCheckout = (
  plan: "monthly" | "annual",
): Promise<{ url: string }> =>
  api("/api/stripe/checkout", { method: "POST", body: { plan } });

export const createStripePortal = (): Promise<{ url: string }> =>
  api("/api/stripe/portal", { method: "POST" });

// ── Monthly reports ──────────────────────────────────────────────────────────

export const getMonthlyReports = (limit = 12): Promise<MonthlyReportsResponse> =>
  api(`/api/reports/monthly?limit=${limit}`);

export const getMonthlyReport = (month: string): Promise<MonthlyReport> =>
  api(`/api/reports/monthly/${month}`);

/** Fetch the rendered monthly-report PDF as base64 (for share/save). */
export const downloadMonthlyReportPdf = (month: string): Promise<string> =>
  apiBinaryBase64(`/api/reports/monthly/${month}/pdf`);

// ── Coach messages ───────────────────────────────────────────────────────────

/** The client's thread with their active coach. 404 when not connected. */
export const getCoachMessages = (): Promise<CoachMessagesResponse> =>
  api("/api/coach/messages");

export const sendCoachMessage = (body: string): Promise<CoachMessageSendResponse> =>
  api("/api/coach/messages", { method: "POST", body: { body } });

export const markCoachThreadRead = (): Promise<{ ok: true }> =>
  api("/api/coach/messages", { method: "PATCH" });

// ── Net worth ──────────────────────────────────────────────────────────────

export const upsertNetWorthSnapshot = (input: {
  netWorthCents: number;
  assetsCents:   number;
  debtsCents:    number;
}) =>
  api<{ month: string }>("/api/net-worth/snapshot", { method: "POST", body: input });
