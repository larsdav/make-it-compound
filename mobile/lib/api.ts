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
  CoachDirectoryResponse,
  CoachMessagesResponse,
  CoachMessageSendResponse,
  DebtsResponse,
  DebtDetailResponse,
  GoalsResponse,
  GoalDetailResponse,
  HouseholdResponse,
  MobileBootResponse,
  MobileVersionResponse,
  MonthlyReportResponse,
  MonthlyReportsListResponse,
  NotificationsResponse,
  PlaidLinkTokenResponse,
  RecurringResponse,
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
  for (const [key, value] of Object.entries(params) as Array<
    [string, string | number | boolean | undefined]
  >) {
    if (value !== undefined && value !== "") qs.set(key, String(value));
  }
  const s = qs.toString();
  return s ? `?${s}` : "";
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
    /** Minimum-supported-version gate. */
    version: () => request<MobileVersionResponse>("/api/mobile/version"),
  },

  accounts: {
    list: () => request<AccountsResponse>("/api/accounts"),
    /** Rename / archive a single account. */
    update: (id: string, body: Json) =>
      request<Json>(`/api/accounts/${id}`, { method: "PATCH", body }),
  },

  plaid: {
    createLinkToken: () =>
      request<PlaidLinkTokenResponse>("/api/plaid/link-token/create", { method: "POST", body: {} }),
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
    update: (id: string, patch: TransactionPatch) =>
      request<{ transaction: Transaction }>(`/api/transactions/${id}`, {
        method: "PATCH",
        body: patch as Json,
      }),
  },

  categories: {
    list: () => request<CategoriesResponse>("/api/categories"),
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

  coach: {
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
  },
};
