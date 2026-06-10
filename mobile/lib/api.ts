/**
 * Typed client for the Compound REST surface (`/api/*` on the Next.js app).
 *
 * Every method maps 1:1 to a route that EXISTS in app/api/ — verified
 * 2026-06-09. Response types come from @compound/shared, which re-exports
 * the repo-root schemas/api/responses.ts (the wire contract the server
 * `satisfies`). Auth is `Authorization: Bearer <supabase access token>`,
 * resolved server-side by lib/auth/api-user.ts.
 *
 * Error contract: non-2xx bodies are `{ error, code?, issues? }`
 * (lib/api-error.ts). `code` slugs are stable — branch on them, never on
 * the message text.
 */

import * as Sentry from "@sentry/react-native";
import type {
  AccountsResponse,
  BudgetsResponse,
  BudgetPutBody,
  CategoriesResponse,
  CoachClientsResponse,
  CoachClientDetailResponse,
  CoachDirectoryResponse,
  CoachMessagesResponse,
  CoachMessageSendResponse,
  CoachMineResponse,
  DebtsResponse,
  DebtDetailResponse,
  GoalsResponse,
  GoalDetailResponse,
  HouseholdResponse,
  MobileBootResponse,
  MobileDashboardResponse,
  MobileVersionResponse,
  MonthlyReportResponse,
  MonthlyReportsListResponse,
  NetWorthSnapshotsResponse,
  NotificationsResponse,
  PlaidLinkTokenResponse,
  RecurringResponse,
  SessionNoteCreateResponse,
  SessionNotesResponse,
  SpendingInsightsResponse,
  Transaction,
  TransactionsResponse,
  TransactionPatch,
  WealthBuildingResponse,
  NotificationPreferences,
  NotificationPreferencesPatch,
} from "@compound/shared";
import { getAccessToken } from "./supabase";

const BASE_URL = process.env.EXPO_PUBLIC_API_URL ?? "https://makeitcompound.com";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly issues?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type Json = Record<string, unknown>;

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: Json;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const token = await getAccessToken();
  const response = await fetch(`${BASE_URL}${path}`, {
    method: options.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (!response.ok) {
    let body: { error?: string; code?: string; issues?: unknown } = {};
    try {
      body = (await response.json()) as typeof body;
    } catch {
      // Non-JSON error body (e.g. an HTML edge error page) — fall through.
    }
    const error = new ApiError(
      response.status,
      body.code ?? "unknown",
      body.error ?? `HTTP ${response.status}`,
      body.issues,
    );
    // 401s are routine (expired session) and handled by the auth gate.
    if (response.status !== 401) {
      Sentry.captureException(error, { extra: { path, status: response.status } });
    }
    throw error;
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/** Build a query string, skipping undefined/empty values. */
function q(params: object): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params) as [string, string | number | boolean | undefined][]) {
    if (value !== undefined && value !== "") qs.set(key, String(value));
  }
  const s = qs.toString();
  return s ? `?${s}` : "";
}

/** GET /api/transactions/export — raw CSV text for one month. */
async function requestText(path: string): Promise<string> {
  const token = await getAccessToken();
  const response = await fetch(`${BASE_URL}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) {
    throw new ApiError(response.status, "unknown", `HTTP ${response.status}`);
  }
  return response.text();
}

/** GET /api/profile — profile detail beyond the boot snapshot. */
export interface ProfileResponse {
  id:                    string;
  email:                 string;
  fullName:              string | null;
  role:                  string;
  householdSize:         number | null;
  monthlyIncomeCents:    number | null;
  avatarUrl:             string | null;
  preferredTimezone:     string | null;
  onboardingCompletedAt: string | null;
  createdAt:             string;
  updatedAt:             string;
}

/** PATCH /api/profile body (subset mobile edits). */
export interface ProfilePatch {
  fullName?:          string | null;
  preferredTimezone?: string | null;
  householdSize?:     number | null;
}

export interface TransactionListParams {
  limit?: number;
  cursor?: string;
  from?: string;
  to?: string;
  account_id?: string;
  category_id?: string;
  q?: string;
}

export const api = {
  mobile: {
    /** App-launch snapshot: user, profile, subscription gate, unread count. */
    boot: () => request<MobileBootResponse>("/api/mobile/boot"),
    /** Minimum-supported-version gate. Public — works pre-login (the token
     *  header is simply ignored). Pass the running app version so the
     *  server computes `blocked` / `updateAvailable`. */
    version: (platform: "ios" | "android", version: string) =>
      request<MobileVersionResponse>(`/api/mobile/version${q({ platform, version })}`),
    /** One-round-trip home-screen aggregate (month totals, top categories,
     *  recent transactions, account health, hasCoach). */
    dashboard: () => request<MobileDashboardResponse>("/api/mobile/dashboard"),
  },

  accounts: {
    list: () => request<AccountsResponse>("/api/accounts"),
    /** Rename / archive a single account. */
    update: (id: string, body: Json) =>
      request<Json>(`/api/accounts/${id}`, { method: "PATCH", body }),
  },

  plaid: {
    /** New connection by default; pass `{ mode: "reauth", itemId }` for
     *  Plaid Link update mode on an item that needs re-auth. */
    createLinkToken: (body: { mode?: "create" | "reauth" | "manage"; itemId?: string } = {}) =>
      request<PlaidLinkTokenResponse>("/api/plaid/link-token/create", {
        method: "POST",
        body: body as Json,
      }),
    exchange: (body: Json) =>
      request<Json>("/api/plaid/exchange", { method: "POST", body }),
    disconnectItem: (itemId: string) =>
      request<Json>(`/api/plaid/items/${itemId}/disconnect`, { method: "POST", body: {} }),
    refreshBalance: () =>
      request<Json>("/api/plaid/refresh-balance", { method: "POST", body: {} }),
  },

  transactions: {
    list: (params: TransactionListParams = {}) =>
      request<TransactionsResponse>(`/api/transactions${q(params)}`),
    get: (id: string) => request<Transaction>(`/api/transactions/${id}`),
    update: (id: string, patch: TransactionPatch) =>
      request<{ transaction: Transaction }>(`/api/transactions/${id}`, {
        method: "PATCH",
        body: patch as Json,
      }),
    /** Raw CSV for one month (YYYY-MM) — caller shares it via expo-sharing. */
    exportCsv: (month: string) =>
      requestText(`/api/transactions/export${q({ month })}`),
  },

  categories: {
    list: () => request<CategoriesResponse>("/api/categories"),
    create: (body: { name: string; icon?: string; isIncome?: boolean }) =>
      request<{ id: string }>("/api/categories", { method: "POST", body: body as Json }),
    /** Partial update; `archived: true` archives (full deletes aren't exposed —
     *  matches the web action; transaction/budget references are preserved). */
    update: (id: string, body: { name?: string; icon?: string | null; archived?: boolean }) =>
      request<Json>(`/api/categories/${id}`, { method: "PATCH", body: body as Json }),
  },

  budget: {
    /** Budget rows for a month (YYYY-MM). */
    get: (month: string) => request<BudgetsResponse>(`/api/budget${q({ month })}`),
    /** Upserts by (category, month). */
    put: (body: BudgetPutBody) =>
      request<Json>("/api/budget", { method: "PUT", body: body as unknown as Json }),
    copyLastMonth: (month: string) =>
      request<Json>("/api/budget/copy-last-month", { method: "POST", body: { month } }),
  },

  goals: {
    list: () => request<GoalsResponse>("/api/goals"),
    get: (id: string) => request<GoalDetailResponse>(`/api/goals/${id}`),
    contribute: (id: string, body: Json) =>
      request<Json>(`/api/goals/${id}/contribute`, { method: "POST", body }),
  },

  debts: {
    list: () => request<DebtsResponse>("/api/debts"),
    get: (id: string) => request<DebtDetailResponse>(`/api/debts/${id}`),
    pay: (id: string, body: Json) =>
      request<Json>(`/api/debts/${id}/pay`, { method: "POST", body }),
  },

  insights: {
    recurring: () => request<RecurringResponse>("/api/insights/recurring"),
    wealthBuilding: () => request<WealthBuildingResponse>("/api/wealth-building"),
    /** Deterministic current-vs-3-month-average anomaly cards (max 5). */
    spending: () => request<SpendingInsightsResponse>("/api/insights/spending"),
  },

  netWorth: {
    /** Latest two monthly snapshots — drives the "vs last month" trend. */
    snapshots: () => request<NetWorthSnapshotsResponse>("/api/net-worth/snapshot"),
    /** Record this month's snapshot (mobile calls once per launch +
     *  on dashboard pull-to-refresh; idempotent upsert per month). */
    recordSnapshot: (body: { netWorthCents: number; assetsCents: number; debtsCents: number }) =>
      request<{ month: string }>("/api/net-worth/snapshot", { method: "POST", body: body as unknown as Json }),
  },

  reports: {
    list: () => request<MonthlyReportsListResponse>("/api/reports/monthly"),
    get: (month: string) => request<MonthlyReportResponse>(`/api/reports/monthly/${month}`),
  },

  notifications: {
    list: () => request<NotificationsResponse>("/api/notifications"),
    markRead: (id: string) =>
      request<Json>(`/api/notifications/${id}`, { method: "PATCH", body: { read: true } }),
    getPreferences: () =>
      request<NotificationPreferences>("/api/notifications/preferences"),
    updatePreferences: (patch: NotificationPreferencesPatch) =>
      request<NotificationPreferences>("/api/notifications/preferences", {
        method: "PATCH",
        body: patch as Json,
      }),
  },

  devices: {
    /** Register the FCM/APNs token for native push (device_tokens table). */
    register: (token: string, platform: "ios" | "android") =>
      request<Json>("/api/devices/register", { method: "POST", body: { token, platform } }),
    unregister: (token: string) =>
      request<Json>("/api/devices/unregister", { method: "POST", body: { token } }),
  },

  household: {
    get: () => request<HouseholdResponse>("/api/household"),
  },

  profile: {
    get: () => request<ProfileResponse>("/api/profile"),
    update: (patch: ProfilePatch) =>
      request<Json>("/api/profile", { method: "PATCH", body: patch as Json }),
  },

  onboarding: {
    /** Marks onboarding complete; first call MUST carry acceptedTerms (the
     *  mobile flow has no separate accept-terms step — the server records
     *  legal acceptance inline). */
    complete: (acceptedTerms: boolean) =>
      request<Json>("/api/onboarding/complete", { method: "POST", body: { acceptedTerms } }),
  },

  stripe: {
    /** Stripe Customer Portal session — open `url` in a system browser tab
     *  (expo-web-browser), never a WebView. */
    portalUrl: () => request<{ url: string }>("/api/stripe/portal", { method: "POST", body: {} }),
  },

  analytics: {
    event: (event: string, metadata?: Record<string, string>, value?: number) =>
      request<Json>("/api/analytics/event", { method: "POST", body: { event, metadata, value } }),
  },

  account: {
    /** Schedules account deletion (grace window server-side). */
    requestDeletion: () =>
      request<Json>("/api/account/delete", { method: "POST", body: {} }),
  },

  legal: {
    /** Re-accept every stale legal doc (boot's `staleLegalDocs`). The server
     *  requires the literal `accepted: true` — same checkbox enforcement as
     *  the web re-accept form. Idempotent when nothing is stale. */
    reaccept: () =>
      request<{ ok: boolean; reaccepted: string[] }>("/api/legal/reaccept", {
        method: "POST",
        body: { accepted: true },
      }),
  },

  coach: {
    /** The caller's connected coach (null when none). */
    mine: () => request<CoachMineResponse>("/api/coach/mine"),
    /** Find-a-coach directory (subscriber-gated, non-personalized). */
    directory: (params: { specialty?: string; cursor?: string; limit?: number } = {}) =>
      request<CoachDirectoryResponse>(`/api/coaches/directory${q(params)}`),
    /** Client side of the coach<->client message thread. */
    messages: () => request<CoachMessagesResponse>("/api/coach/messages"),
    sendMessage: (body: string) =>
      request<CoachMessageSendResponse>("/api/coach/messages", { method: "POST", body: { body } }),
    connect: (code: string) =>
      request<Json>("/api/coach/connect", { method: "POST", body: { code } }),
    disconnect: () =>
      request<Json>("/api/coach/disconnect", { method: "POST", body: {} }),
    /** Coach side: thread with one client. */
    clientMessages: (clientId: string) =>
      request<CoachMessagesResponse>(`/api/coach/clients/${clientId}/messages`),
    sendClientMessage: (clientId: string, body: string) =>
      request<CoachMessageSendResponse>(`/api/coach/clients/${clientId}/messages`, {
        method: "POST",
        body: { body },
      }),

    // ── Coach zone (Session 3 mirrors — coach role required) ──────────────
    /** Connected-client roster with health enrichment (single page;
     *  nextCursor is reserved for future pagination). */
    getClients: () => request<CoachClientsResponse>("/api/coach/clients"),
    /** One client's roster row + latest session-note preview. */
    getClient: (clientId: string) =>
      request<CoachClientDetailResponse>(`/api/coach/clients/${clientId}`),
    /** Read-only client budget — same shape/math as the client's own
     *  GET /api/budget. month is YYYY-MM-01. */
    getClientBudget: (clientId: string, month: string) =>
      request<BudgetsResponse>(`/api/coach/clients/${clientId}/budget${q({ month })}`),
    /** The CLIENT's categories (ids are per-user — the coach's own
     *  /api/categories can never resolve a client's names/icons). */
    getClientCategories: (clientId: string) =>
      request<CategoriesResponse>(`/api/coach/clients/${clientId}/categories`),
    /** Read-only client transactions — same params/shape as GET /api/transactions. */
    getClientTransactions: (clientId: string, params: TransactionListParams = {}) =>
      request<TransactionsResponse>(`/api/coach/clients/${clientId}/transactions${q(params)}`),
    /** Coach-private session notes, newest first. */
    getNotes: (clientId: string) =>
      request<SessionNotesResponse>(`/api/coach/clients/${clientId}/notes`),
    createNote: (clientId: string, body: { note: string; sessionDate?: string }) =>
      request<SessionNoteCreateResponse>(`/api/coach/clients/${clientId}/notes`, {
        method: "POST",
        body: body as Json,
      }),
    updateNote: (clientId: string, noteId: string, body: { note?: string; sessionDate?: string }) =>
      request<SessionNoteCreateResponse>(`/api/coach/clients/${clientId}/notes/${noteId}`, {
        method: "PATCH",
        body: body as Json,
      }),
    deleteNote: (clientId: string, noteId: string) =>
      request<void>(`/api/coach/clients/${clientId}/notes/${noteId}`, { method: "DELETE" }),
    /** Email a client invitation (plan-limit enforced server-side; stable
     *  error codes: client_limit_reached | no_active_coach_subscription |
     *  invite_email_failed). */
    inviteClient: (email: string, personalMessage?: string) =>
      request<{ ok: boolean }>("/api/coach/invites", {
        method: "POST",
        body: { email, ...(personalMessage ? { personalMessage } : {}) },
      }),
  },
};
