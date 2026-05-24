/**
 * Thin typed wrappers around the api() client. One function per logical
 * endpoint — keeps the call sites short and the JSON shape consistent.
 */

import { api } from "./client";
import type {
  AccountsResponse,
  BootResponse,
  Category,
  Transaction,
  TransactionsResponse,
  VersionResponse,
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

// ── Core data ───────────────────────────────────────────────────────────────

export const listAccounts = (): Promise<AccountsResponse> =>
  api<AccountsResponse>("/api/accounts");

export const listTransactions = (params: {
  limit?:      number;
  cursor?:     string;
  from?:       string;
  to?:         string;
  accountId?:  string;
  categoryId?: string;
  q?:          string;
} = {}): Promise<TransactionsResponse> => {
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

export const updateTransactionCategory = (id: string, categoryId: string | null) =>
  api<Transaction>(`/api/transactions/${id}`, { method: "PATCH", body: { categoryId } });

export const listCategories = (): Promise<{ categories: Category[] }> =>
  api("/api/categories");
