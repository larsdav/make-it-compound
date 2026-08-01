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
  AskResponse,
  BillsResponse,
  BudgetMethodChangeResponse,
  BudgetMethodInitializeResponse,
  BudgetMethodRestorableResponse,
  BudgetMethodRestoreResponse,
  BudgetMethodSettingsResponse,
  BudgetMethodWire,
  BudgetTargetsStateResponse,
  BudgetsResponse,
  BudgetPutBody,
  CategoryTargetsResponse,
  InterestSummaryResponse,
  CustomSetupStateResponse,
  CustomSummaryResponse,
  DaytodayAverageResponse,
  DetectedFixedBillsResponse,
  FiftyThirtyTwentyBucketWire,
  FiftyThirtyTwentySetupStateResponse,
  EnvelopeSetupStateResponse,
  EnvelopeSummaryResponse,
  FiftyThirtyTwentySummaryResponse,
  MethodBucketLinkSaveResponse,
  MethodLensResponse,
  MethodLinkSaveResponse,
  MethodLinksResponse,
  MethodPickerResponse,
  OnboardingSummaryResponse,
  PayYourselfFirstSetupStateResponse,
  PayYourselfFirstSummaryResponse,
  PayYourselfFirstTargetTypeWire,
  ZeroBasedCategoryDeleteResponse,
  ZeroBasedSetupStateResponse,
  ZeroBasedSummaryResponse,
  CategoriesResponse,
  CategoryRulesResponse,
  CoachClientsResponse,
  CoachClientDetailResponse,
  CoachSeatUsageResponse,
  SponsorshipMutationResponse,
  AssignmentsResponse,
  CoachDirectoryResponse,
  CoachInvitationsResponse,
  CoachReferralsResponse,
  CoachInvoicesResponse,
  DiscussionPointsResponse,
  CoachMessagesResponse,
  CoachMessageSendResponse,
  CoachMineResponse,
  CoachOnboardingProgressResponse,
  DebtsResponse,
  DebtDetailResponse,
  GoalsResponse,
  GoalDetailResponse,
  HouseholdResponse,
  MobileBootResponse,
  MobileDashboardResponse,
  MobileVersionResponse,
  AnnualWrappedResponse,
  WrappedShareStateResponse,
  WrappedShareRevokeResponse,
  MonthlyReportResponse,
  MonthlyReportsListResponse,
  NetWorthMilestoneResponse,
  NetWorthSnapshotsResponse,
  HomeValueEstimateResponse,
  HomeValueLinkResponse,
  NoteSummaryResponse,
  NotificationsResponse,
  SessionBriefResponse,
  PlaidLinkTokenResponse,
  RecurringResponse,
  SessionNoteCreateResponse,
  SessionNotesResponse,
  SpendingInsightsResponse,
  Transaction,
  TransactionDetail,
  TransactionsResponse,
  BucketTransactionsResponse,
  TransferPairsResponse,
  TransactionPatch,
  WealthBuildingResponse,
  MerchantAutomapResponse,
  NotificationPreferences,
  NotificationPreferencesPatch,
  OnboardingAnswersBody,
  // Progress surface (growth) — weekly health score, streaks, badges, wins;
  // the post-onboarding checklist; the weekly round-up nudge.
  ProgressResponse,
  GettingStartedResponse,
  RoundupResponse,
  ReceiptInboxResponse,
  HsaVaultResponse,
} from "@compound/shared";
import { Platform } from "react-native";
import Constants from "expo-constants";
import { getAccessToken } from "./supabase";
import { getStepUpToken } from "./step-up-state";

const BASE_URL = process.env.EXPO_PUBLIC_API_URL ?? "https://makeitcompound.com";

/** Identifies the native client to the server ("<platform> <appVersion>").
 *  The boot endpoint turns this into the active_sessions device label so a
 *  phone shows up as e.g. "Compound app on iOS" in Settings → Active Sessions. */
const CLIENT_HEADER = `${Platform.OS} ${Constants.expoConfig?.version ?? "1.0.0"}`;

/** lib/coach/action-items.ActionItem wire shape. */
export interface ActionItem {
  id: string;
  coachId: string;
  clientId: string;
  title: string;
  detail: string | null;
  dueDate: string | null;
  status: "open" | "done" | "dismissed";
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** lib/coach/goal-proposals.GoalProposal wire shape. */
export interface GoalProposal {
  id: string;
  coachId: string;
  clientId: string;
  title: string;
  rationale: string | null;
  targetCents: number;
  targetDate: string | null;
  emoji: string | null;
  status: "proposed" | "accepted" | "declined" | "withdrawn";
  acceptedGoalId: string | null;
  decidedAt: string | null;
  createdAt: string;
}

/** lib/coach/cadence.CadenceRow wire shape. */
export interface CoachCadence {
  coachId: string;
  clientId: string;
  cadence: "weekly" | "biweekly" | "monthly" | "quarterly" | "off";
  nextSessionAt: string | null;
  lastBriefSentAt: string | null;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly issues?: unknown,
    /** Full parsed error body — carries well-known `extra` fields merged in
     *  by the server's apiError() (e.g. `count` on `transactions_mapped`). */
    public readonly body?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type Json = Record<string, unknown>;

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: Json;
  /** Status codes that are an EXPECTED outcome for this call and must not be
   *  reported to Sentry (the ApiError is still thrown so the caller's error
   *  path runs). Used by the method-summary GETs, where a 404 is the benign
   *  stale-method race: the cached budget method still says e.g. "envelope"
   *  while the server has already archived that setup (a web/coach method
   *  change, or a household partner whose owner switched). The section UI
   *  degrades gracefully and the next budget-method refetch unmounts it. */
  expectStatuses?: number[];
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const token = await getAccessToken();
  const stepUp = getStepUpToken();
  const response = await fetch(`${BASE_URL}${path}`, {
    method: options.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      "X-Compound-Client": CLIENT_HEADER,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      // Step-up proof for gated routes (account delete, export, session
      // revoke, recovery codes) — harmless elsewhere, so always attached
      // while fresh.
      ...(stepUp ? { "x-mic-step-up": stepUp } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (!response.ok) {
    let body: { error?: string; code?: string; issues?: unknown } & Record<string, unknown> = {};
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
      body,
    );
    // Which failures are worth a client-side Sentry event:
    //   • 401 — routine expired session, handled by the auth gate. Never report.
    //   • caller-expected statuses (e.g. the 404 a stale method summary returns).
    //   • 5xx / 429 — a SERVER problem the server already reports via its own
    //     Sentry path. Capturing here too just double-counts: one backend
    //     incident × N devices × query retries = thousands of duplicate Issues.
    // Everything else (client-side 4xx that isn't expected) is worth a look.
    const isServerSide = response.status >= 500 || response.status === 429;
    if (
      response.status !== 401 &&
      !isServerSide &&
      !options.expectStatuses?.includes(response.status)
    ) {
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
    const error = new ApiError(response.status, "unknown", `HTTP ${response.status}`);
    // Mirror request(): surface server-side export failures to Sentry. 401s are
    // routine token expiry (handled by auto-refresh) so they're never reported.
    if (response.status !== 401) {
      Sentry.captureException(error, { extra: { path, status: response.status } });
    }
    throw error;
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
  /** Pre-tax paycheck contributions (monthly) + gross income — feed the REAL
   *  savings rate and a sharper FI date. Null = not entered. */
  pretax401kCents:       number | null;
  pretaxMatchCents:      number | null;
  pretaxHsaCents:        number | null;
  grossIncomeCents:      number | null;
  avatarUrl:             string | null;
  preferredTimezone:     string | null;
  onboardingCompletedAt: string | null;
  createdAt:             string;
  updatedAt:             string;
}

/** PATCH /api/profile body (subset mobile edits). */
export interface ProfilePatch {
  fullName?:           string | null;
  preferredTimezone?:  string | null;
  householdSize?:      number | null;
  /** Declared monthly take-home (after taxes). Every budget method's income
   *  syncs from this when set (household-summed) — see budget-targets/income. */
  monthlyIncomeCents?: number | null;
  /** Pre-tax paycheck contributions (monthly) + gross income — power the real
   *  savings rate / FI date. All optional, nullable to clear. */
  pretax401kCents?:    number | null;
  pretaxMatchCents?:   number | null;
  pretaxHsaCents?:     number | null;
  grossIncomeCents?:   number | null;
}

/**
 * PATCH /api/transactions/[id] body (2026-07-15 widen). Adds manual-row
 * CORE-FIELD edits on top of the shared metadata patch (categoryId/notes/
 * excludedFromRate/createRule): `name`, `date` ("YYYY-MM-DD"), `amount`
 * (positive dollars STRING — "12.34", same shape as `create`), and
 * `isIncome` (the server negates for income, exactly like `create`). These
 * four are owner-only and apply to `is_manual=1` rows only — a synced/
 * foreign row 404s. Changing the amount of a split transaction returns 409
 * with the stable code `has_splits` and a user-ready `error` message.
 */
export type TransactionUpdatePatch = TransactionPatch & {
  name?: string;
  date?: string;
  amount?: string;
  isIncome?: boolean;
};

export interface TransactionListParams {
  limit?: number;
  cursor?: string;
  from?: string;
  to?: string;
  account_id?: string;
  category_id?: string;
  q?: string;
}

/**
 * Smart transaction search wire types (2026-07-14 — mirrors
 * schemas/api/responses.ts transactionSearchResponseSchema; not yet
 * re-exported via @compound/shared, so declared locally here). All fields
 * beyond the original semantic-search shape are optional/nullable per the
 * "older server tolerance" rule — a mobile build must parse a response from
 * a server that predates the smart pipeline.
 */
export interface TransactionSearchResult {
  id: string;
  date: string;
  name: string;
  merchantName: string | null;
  amountCents: number;
  pending: boolean;
  notes: string | null;
  category: { name: string; icon: string; color: string } | null;
  account: { name: string; mask: string | null } | null;
  score: number;
  budgetMethod?: BudgetMethodWire | null;
  bucketOrCategory?: string | null;
  source?: "semantic" | "exact" | "both";
}

/** What the smart pipeline understood from the query — lets the client
 *  render "June · over $50" style pills. Absent = older server. */
export interface TransactionSearchIntent {
  semanticText: string;
  dateFrom: string | null;
  dateTo: string | null;
  amountMinCents: number | null;
  amountMaxCents: number | null;
  direction: "spend" | "income" | null;
  source: "deterministic" | "ai";
}

export interface TransactionSearchResponse {
  query: string;
  method: BudgetMethodWire | null;
  transactions: TransactionSearchResult[];
  intent?: TransactionSearchIntent;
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
    /** Native-client crash/diagnostic escape hatch (2026-07-27) — reports
     *  through our own API because iOS Sentry + OTA delivery are both dead on
     *  locally-archived builds. Fire-and-forget; see lib/signout-trap.ts. */
    diagnostic: (body: {
      kind: string;
      message: string;
      stack?: string;
      step?: string;
      build?: string;
      platform?: "ios" | "android";
    }) => request<{ ok: true }>("/api/mobile/diagnostic", { method: "POST", body: body as Json }),
  },

  billing: {
    /** POST /api/billing/apple/verify — grant entitlement for a StoreKit
     *  transaction. The server fetches authoritative state from Apple; the
     *  transactionId is the only client input it trusts. Idempotent.
     *  404 `transaction_not_found` is expected transiently right after a
     *  purchase (lib/iap.ts retries it) — don't Sentry it. */
    appleVerify: (transactionId: string) =>
      request<{ subscription: { plan: string; status: string; planTier: "base" | "plus"; billingProvider: "apple" } }>(
        "/api/billing/apple/verify",
        { method: "POST", body: { transactionId }, expectStatuses: [404] },
      ),
    /** Play twin of appleVerify — same transient-404 contract; 409
     *  `purchase_pending` while a slow payment method settles. */
    googleVerify: (purchaseToken: string) =>
      request<{ subscription: { plan: string; status: string; planTier: "base" | "plus"; billingProvider: "google" } }>(
        "/api/billing/google/verify",
        { method: "POST", body: { purchaseToken }, expectStatuses: [404] },
      ),
  },

  accounts: {
    list: () => request<AccountsResponse>("/api/accounts"),
    /** Create a manual account. Balances are decimal STRINGS ("1234.56",
     *  negative allowed for credit/loan owed) — matches the web
     *  createAccount action's contract. */
    create: (body: {
      name: string;
      institutionName?: string;
      mask?: string;
      type: string;
      subtype: string;
      currentBalance: string;
      availableBalance?: string;
      /** Plain street address for a property/home; persisted only for
       *  type=other/subtype=property, ignored otherwise. */
      address?: string;
      /** Tax bucket (migration 0143) — one of TAX_TREATMENTS ("taxable" |
       *  "traditional" | "roth" | "hsa" | "529" | "cash"), or "" to leave
       *  untagged. Omitted = untouched (matches the server's contract —
       *  GET /api/accounts does NOT echo this back, so callers that can't
       *  see the current value should only send it when the user explicitly
       *  picks one, never a default). Drives the HSA vault + net-worth tax
       *  buckets. */
      taxTreatment?: string;
    }) => request<{ id: string }>("/api/accounts", { method: "POST", body: body as Json }),
    /** PATCH — `{ name }` alone is a rename (works on Plaid rows too);
     *  the full shape edits a manual account. `taxTreatment` follows the same
     *  contract as `create` above ('' clears, omitted leaves untouched) — the
     *  generic `Json` body already carries it through, no separate param. */
    update: (id: string, body: Json) =>
      request<Json>(`/api/accounts/${id}`, { method: "PATCH", body }),
    /** Delete a manual account AND its transactions (mirrors the web
     *  deleteAccount action). */
    delete: (id: string) =>
      request<Json>(`/api/accounts/${id}`, { method: "DELETE" }),

    /** Home-value (AVM) controls for a manual PROPERTY account. Gated by
     *  HOME_VALUE_ENABLED server-side (routes 404 when off). Mirrors the web
     *  home-value Server Actions; addresses are plain strings (city/state/ZIP
     *  optional). All amounts integer cents. See specs/home-value-integration.md. */
    homeValue: {
      /** Preview an estimate without persisting (so the user sees it first). */
      preview: (body: { line1: string; city?: string; state?: string; postalCode?: string }) =>
        request<HomeValueEstimateResponse>("/api/home-value/estimate", { method: "POST", body: body as Json }),
      /** Current link state + latest estimate for a property account. */
      get: (accountId: string) =>
        request<HomeValueLinkResponse>(`/api/accounts/${accountId}/home-value`),
      /** Link an address: estimate, persist, set balance, enable auto-sync. */
      link: (accountId: string, body: { line1: string; city?: string; state?: string; postalCode?: string }) =>
        request<HomeValueLinkResponse>(`/api/accounts/${accountId}/home-value`, { method: "POST", body: body as Json }),
      /** Toggle auto-sync and/or the keep-my-manual-value override. */
      update: (accountId: string, body: { autoSync?: boolean; manualOverride?: boolean }) =>
        request<HomeValueLinkResponse>(`/api/accounts/${accountId}/home-value`, { method: "PATCH", body: body as Json }),
      /** Detach the link (revert to a plain manual property; history kept). */
      detach: (accountId: string) =>
        request<Json>(`/api/accounts/${accountId}/home-value`, { method: "DELETE" }),
      /** Manually refresh the estimate now (rate-limited; respects override). */
      refresh: (accountId: string) =>
        request<Json>(`/api/accounts/${accountId}/home-value/sync`, { method: "POST", body: {} }),
    },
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
    /** Create a manual transaction (is_manual=1 — never touched by Plaid
     *  sync). `amount` is a positive decimal STRING ("12.50") and `isIncome`
     *  picks the sign — matches the web createTransaction action's contract. */
    create: (body: {
      date: string;
      name: string;
      amount: string;
      accountId: string;
      categoryId?: string | null;
      notes?: string;
      isIncome?: boolean;
    }) => request<{ id: string }>("/api/transactions", { method: "POST", body: body as Json }),
    /** GET detail — widened beyond the list row (2026-07-15): merchant
     *  normalization, category source/confidence, resolved account/category,
     *  splits, transfer-pair membership, recurring badge/stream, and
     *  same-merchant history. Every added field is optional — an older
     *  server response still parses as a plain Transaction. */
    get: (id: string) => request<TransactionDetail>(`/api/transactions/${id}`),
    update: (id: string, patch: TransactionUpdatePatch) =>
      request<{ transaction: Transaction }>(`/api/transactions/${id}`, {
        method: "PATCH",
        body: patch as Json,
      }),
    /** Delete a manual transaction (is_manual=1 only — Plaid rows 404). */
    delete: (id: string) =>
      request<{ ok: true }>(`/api/transactions/${id}`, { method: "DELETE" }),
    /** Receipt/photo attachments (migration 0137) — multipart upload mirroring
     *  `profile.uploadAvatar`'s RN FormData pattern (field name "file", NOT
     *  "image" — see app/api/transactions/[id]/attachments/route.ts). Returns
     *  the transaction's FULL refreshed attachment list (the server re-reads
     *  after insert) — replace the caller's local list wholesale with it
     *  rather than append-guessing. Stable error statuses: 409
     *  `attachment_limit` | 413 `attachment_too_large` | 400 (unsupported
     *  type) — all carry a user-ready `error` string, so callers should show
     *  `err.message` directly on ApiError rather than routing through
     *  messageForError (see the transaction-detail screen's
     *  attachmentErrorMessage helper). */
    uploadAttachment: async (
      txnId: string,
      uri: string,
      mimeType: string,
      filename: string,
    ): Promise<{ ok: true; attachments: NonNullable<TransactionDetail["attachments"]> }> => {
      const token = await getAccessToken();
      const form = new FormData();
      // RN's FormData file part — not a web File object (mirrors profile.uploadAvatar).
      form.append("file", {
        uri,
        name: filename,
        type: mimeType,
      } as unknown as Blob);
      const response = await fetch(`${BASE_URL}/api/transactions/${txnId}/attachments`, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      if (!response.ok) {
        let body: { error?: string; code?: string } = {};
        try { body = (await response.json()) as typeof body; } catch { /* non-JSON */ }
        throw new ApiError(response.status, body.code ?? "unknown", body.error ?? `HTTP ${response.status}`);
      }
      return (await response.json()) as { ok: true; attachments: NonNullable<TransactionDetail["attachments"]> };
    },
    /** DELETE /api/attachments/[id] — the uploader or the transaction's owner
     *  only (403 otherwise); an out-of-household id 404s indistinguishably. */
    deleteAttachment: (id: string) =>
      request<{ ok: true }>(`/api/attachments/${id}`, { method: "DELETE" }),
    /** POST /api/attachments/[id]/extract — (re)run the receipt vision pass
     *  (migration 0138) for one IMAGE attachment and return the refreshed
     *  wire attachment (extraction + suggestions once it lands `done`). For
     *  pre-0138 uploads (no extraction field) and `failed` retries; runs
     *  INLINE server-side, so the response carries the final status.
     *  Rate-limited 10/user/hour; a PDF gets 400 `extract_unsupported`.
     *  Errors carry a user-ready `error` string — surface via the detail
     *  screen's attachmentErrorMessage like the other attachment calls. */
    scanAttachment: (id: string) =>
      request<{ ok: true; attachment: NonNullable<TransactionDetail["attachments"]>[number] }>(
        `/api/attachments/${id}/extract`,
        { method: "POST" },
      ),
    /** PATCH /api/attachments/[id]/item-category — correct one receipt line
     *  item's category tag (2026-07-16). `index` is the wire item's `index`
     *  field (its position in the STORED extraction); `categoryId: null`
     *  clears the tag. Returns the refreshed attachment with the suggestion
     *  bundle recomputed from the corrected tags. Receipt metadata only —
     *  never writes the transaction. Not Plus-gated (no model call). */
    setAttachmentItemCategory: (id: string, index: number, categoryId: string | null) =>
      request<{ ok: true; attachment: NonNullable<TransactionDetail["attachments"]>[number] }>(
        `/api/attachments/${id}/item-category`,
        { method: "PATCH", body: { index, categoryId } },
      ),
    /**
     * Authed source for one attachment, shaped exactly for RN `<Image>` /
     * expo-image's `source` prop: `GET /api/attachments/[id]` streams from
     * the PRIVATE bucket and REQUIRES a bearer token (there's no public
     * attachment URL, unlike avatars/logos), so a plain `{ uri }` source
     * 401s. Async because `getAccessToken()` is (a Supabase session read,
     * refreshing when stale) — callers resolve it per attachment id (e.g. via
     * a small batched query) and spread the result straight into `source`.
     * Also doubles as the URL source for the PDF share-sheet flow
     * (`lib/share-pdf.ts`'s `sharePdf` resolves its own token for the
     * download, so callers there only need `.uri`).
     */
    attachmentSource: async (id: string): Promise<{ uri: string; headers: Record<string, string> }> => {
      const token = await getAccessToken();
      return {
        uri: `${BASE_URL}/api/attachments/${id}`,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      };
    },
    /** Multi-select bulk actions (≤500 ids). `categorize` with categoryId=null
     *  clears the category; `delete` only removes manual rows; `exclude` flags
     *  spend rows as one-offs. Owner-scoped server-side. */
    bulk: (
      body:
        | { op: "categorize"; ids: string[]; categoryId: string | null }
        | { op: "delete"; ids: string[] }
        | { op: "exclude"; ids: string[]; excluded: boolean },
    ) => request<{ ok: true }>("/api/transactions/bulk", { method: "POST", body: body as Json }),
    /** Raw CSV for one month (YYYY-MM) — caller shares it via expo-sharing. */
    exportCsv: (month: string) =>
      requestText(`/api/transactions/export${q({ month })}`),
    /** Pending suggested transfer pairs awaiting review (Plaid sync + the
     *  heuristic pairing pass insert them) — the mobile mirror of the web
     *  SuggestedTransfersCard read. Newest first, ≤25. */
    transferPairs: () =>
      request<TransferPairsResponse>("/api/transactions/transfer-pairs"),
    /** Resolve one suggested/confirmed pair. `confirm` stamps both legs with
     *  the Account-transfer category (keeps them out of spending totals);
     *  `reject` = "not a transfer" (sticks across syncs); `unlink` undoes a
     *  confirmed pair. Stable error code: pair_not_found (already handled /
     *  foreign id). */
    resolveTransferPair: (pairId: string, action: "confirm" | "reject" | "unlink") =>
      request<{ ok: true }>(`/api/transactions/transfer-pairs/${pairId}`, {
        method: "POST",
        body: { action },
      }),
    /** Manually mark one transaction as a transfer (no matched opposite leg).
     *  Stable error code: transaction_not_found. */
    markAsTransfer: (txnId: string) =>
      request<{ ok: true }>("/api/transactions/transfer-pairs", {
        method: "POST",
        body: { txnId },
      }),
    /** "Smart search" (2026-07-14) — semantic + exact-constraint pipeline
     *  (lib/search/transactions-smart.ts), scoped to the caller's household
     *  and resolved budget method server-side. Rate-limited 30/min. Response
     *  additions (`intent`, per-hit `source`) are additive/optional. */
    search: (body: { query: string; limit?: number }) =>
      request<TransactionSearchResponse>("/api/app/transactions/search", {
        method: "POST",
        body: body as Json,
      }),
  },

  /** Receipt inbox (migration 0139) — capture-first receipts uploaded with NO
   *  transaction chosen; the server suggests up to 3 candidate matches
   *  (amount within ±max($1,2%), date ±3 days) and the user confirms via
   *  `match`. See app/api/receipts/inbox/route.ts + [inboxId]/route.ts +
   *  [inboxId]/match/route.ts for the full contract. */
  receiptInbox: {
    list: () => request<ReceiptInboxResponse>("/api/receipts/inbox"),
    /** Multipart `file` upload mirroring `transactions.uploadAttachment`'s RN
     *  FormData pattern (field name "file"). 20 unmatched per household max
     *  (409 `inbox_full`, user-ready `error` string). Returns the newly
     *  created inbox row (extraction still pending server-side — the caller
     *  should invalidate + poll the list like the detail screen's
     *  attachment flow). */
    upload: async (
      uri: string,
      mimeType: string,
      filename: string,
    ): Promise<{ ok: true; receipt: ReceiptInboxResponse["receipts"][number] }> => {
      const token = await getAccessToken();
      const form = new FormData();
      form.append("file", { uri, name: filename, type: mimeType } as unknown as Blob);
      const response = await fetch(`${BASE_URL}/api/receipts/inbox`, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      if (!response.ok) {
        let body: { error?: string; code?: string } = {};
        try { body = (await response.json()) as typeof body; } catch { /* non-JSON */ }
        throw new ApiError(response.status, body.code ?? "unknown", body.error ?? `HTTP ${response.status}`);
      }
      return (await response.json()) as { ok: true; receipt: ReceiptInboxResponse["receipts"][number] };
    },
    /** Attach an inbox receipt to a transaction (usually one of the server's
     *  candidates, but any household transaction id is accepted). Stable
     *  error code: attachment_limit. */
    match: (id: string, transactionId: string) =>
      request<{ ok: true; attachmentId: string; transactionId: string }>(
        `/api/receipts/inbox/${id}/match`,
        { method: "POST", body: { transactionId } },
      ),
    /** Hard-deletes the R2 object + row — removes it from the inbox for good. */
    dismiss: (id: string) =>
      request<{ ok: true }>(`/api/receipts/inbox/${id}`, { method: "DELETE" }),
    /** Authed source for one inbox receipt's bytes, shaped for RN <Image> /
     *  expo-image's `source` prop — mirrors `transactions.attachmentSource`
     *  (private-bucket route, requires a bearer token). */
    source: async (id: string): Promise<{ uri: string; headers: Record<string, string> }> => {
      const token = await getAccessToken();
      return {
        uri: `${BASE_URL}/api/receipts/inbox/${id}`,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      };
    },
  },

  categories: {
    /** FULL list, archived included (2026-06-12): archived categories must
     *  still resolve name/icon for historical transactions — building a
     *  lookup from an active-only list renders them "Uncategorized". Filter
     *  `!c.archivedAt` before OFFERING categories in a picker (matches the
     *  web `pickerCategories` convention). */
    list: () => request<CategoriesResponse>("/api/categories?includeArchived=1"),
    /** Deprecated alias of `list` — kept for the settings/categories manager. */
    listAll: () => request<CategoriesResponse>("/api/categories?includeArchived=1"),
    create: (body: {
      name: string;
      icon?: string;
      color?: string;
      isIncome?: boolean;
      kind?: "expense" | "income" | "transfer" | "interest";
      flowRole?: "saving" | "investing" | "debt_paydown" | null;
    }) => request<{ id: string }>("/api/categories", { method: "POST", body: body as Json }),
    /** Partial update; `archived: true` archives (full deletes aren't exposed —
     *  matches the web action; transaction/budget references are preserved).
     *  A non-null flowRole forces kind='transfer' server-side (the savings-rate
     *  contract) — send both like the web form does. */
    update: (
      id: string,
      body: {
        name?: string;
        icon?: string | null;
        color?: string | null;
        archived?: boolean;
        kind?: "expense" | "income" | "transfer" | "interest" | "reward";
        flowRole?: "saving" | "investing" | "debt_paydown" | null;
      },
    ) => request<Json>(`/api/categories/${id}`, { method: "PATCH", body: body as Json }),
  },

  categoryRules: {
    /** Rules + the same conflict analysis the web rules page renders. */
    list: () => request<CategoryRulesResponse>("/api/category-rules"),
    /** `amountCents` null/omitted = any amount; payment-network merchants
     *  (Venmo, Zelle, …) REQUIRE an amount — the server rejects wildcards
     *  with code "wire_needs_amount". */
    create: (body: {
      pattern: string;
      matchType: "contains" | "startsWith" | "exact";
      categoryId: string;
      amountCents?: number | null;
    }) => request<Json>("/api/category-rules", { method: "POST", body: body as Json }),
    delete: (id: string) =>
      request<Json>(`/api/category-rules/${id}`, { method: "DELETE" }),
    /** Run all rules over uncategorized transactions. */
    apply: () =>
      request<{ applied: number }>("/api/category-rules/apply", { method: "POST", body: {} }),
  },

  /** Merchant auto-categorization overrides — "never auto-categorize" list
   *  (everything-stores like Amazon + user additions). Affects the four
   *  mapping-based budget methods' auto-mapping only. */
  merchantAutomap: {
    list: () => request<MerchantAutomapResponse>("/api/settings/merchant-automap"),
    /** `abstain=true` = never auto-categorize; `false` re-enables auto-mapping.
     *  Returns the full refreshed list. */
    set: (merchant: string, abstain: boolean) =>
      request<MerchantAutomapResponse>("/api/settings/merchant-automap", {
        method: "POST",
        body: { merchant, abstain },
      }),
  },

  budget: {
    /** Budget rows for a month (YYYY-MM). */
    get: (month: string) => request<BudgetsResponse>(`/api/budget${q({ month })}`),
    /** Upserts by (category, month). */
    put: (body: BudgetPutBody) =>
      request<Json>("/api/budget", { method: "PUT", body: body as unknown as Json }),
    copyLastMonth: (month: string) =>
      request<Json>("/api/budget/copy-last-month", { method: "POST", body: { month } }),
    /** Drill-down: the transactions inside one budget bucket/category/envelope
     *  for the live budget month. `spentCents` reconciles EXACTLY to the
     *  bucket's spend bar. Only the four mapping methods (envelope, zero_based,
     *  fifty_thirty_twenty, custom) respond; plan_ahead/PYF → 409 no_drilldown.
     *  bucketId = envelope id / zero-based category id / custom bucket id /
     *  50-30-20 key ('needs'|'wants'|'savings'). */
    bucketTransactions: (bucketId: string) =>
      request<BucketTransactionsResponse>(
        `/api/budget/bucket-transactions${q({ bucket_id: bucketId })}`,
      ),
    /** Enable/disable month-to-month rollover for one envelope (budgets row
     *  id from the GET response) — mirror of web's toggleBudgetRollover. */
    setRollover: (budgetId: string, rollover: boolean) =>
      request<{ ok: boolean }>(`/api/budget/${budgetId}`, {
        method: "PATCH",
        body: { rollover },
      }),
    /** Move budget between two envelopes for a month (YYYY-MM-01). Stable
     *  error codes: same_category | missing_from | missing_to | insufficient. */
    cover: (body: {
      month: string;
      fromCategoryId: string;
      toCategoryId: string;
      amountCents: number;
      note?: string;
    }) => request<{ id: string }>("/api/budget/cover", { method: "POST", body: body as Json }),
    /** Category sinking-fund targets ("save $1,200 for Holiday Gifts by
     *  December"). Progress comes computed server-side — savedCents is the
     *  category's current-month rollover carry, same as the web panel. */
    targets: {
      list: () => request<CategoryTargetsResponse>("/api/budget/targets"),
      /** One target per category; PUT is create-or-update. */
      set: (body: {
        categoryId: string;
        targetCents: number;
        targetDate?: string | null;
        note?: string | null;
      }) =>
        request<{ ok: boolean }>("/api/budget/targets", { method: "PUT", body: body as Json }),
      remove: (categoryId: string) =>
        request<{ ok: boolean }>(`/api/budget/targets?categoryId=${encodeURIComponent(categoryId)}`, {
          method: "DELETE",
        }),
    },
  },

  goals: {
    list: () => request<GoalsResponse>("/api/goals"),
    get: (id: string) => request<GoalDetailResponse>(`/api/goals/${id}`),
    /** All amounts integer cents. `accountId` links balance-tracked progress. */
    create: (body: {
      title: string;
      type?: "savings" | "emergency_fund" | "sinking_fund" | "debt_payoff";
      emoji?: string | null;
      targetAmount: number;
      targetDate?: string | null;
      color?: string;
      isFamilyVisible?: boolean;
      accountId?: string | null;
    }) => request<{ id: string }>("/api/goals", { method: "POST", body: body as Json }),
    update: (id: string, patch: Json) =>
      request<Json>(`/api/goals/${id}`, { method: "PATCH", body: patch }),
    remove: (id: string) => request<void>(`/api/goals/${id}`, { method: "DELETE" }),
    /** `amount` is integer cents; negative = withdrawal. The server clamps
     *  the running total to [0, target] and auto-completes at 100%. */
    contribute: (id: string, body: { amount: number; note?: string | null }) =>
      request<Json>(`/api/goals/${id}/contribute`, { method: "POST", body: body as Json }),
    /** Edit one contribution ledger entry (unlinked goals only — linked goals
     *  derive progress from the account and 400). `amount` is integer cents. */
    updateContribution: (goalId: string, entryId: string, body: { amount: number; note?: string | null }) =>
      request<Json>(`/api/goals/${goalId}/contribute/${entryId}`, { method: "PATCH", body: body as Json }),
    deleteContribution: (goalId: string, entryId: string) =>
      request<Json>(`/api/goals/${goalId}/contribute/${entryId}`, { method: "DELETE" }),
  },

  debts: {
    list: () => request<DebtsResponse>("/api/debts"),
    get: (id: string) => request<DebtDetailResponse>(`/api/debts/${id}`),
    /** All amounts integer cents; APR in basis points (5.25% = 525). */
    create: (body: {
      name: string;
      type: string;
      balanceCents: number;
      originalBalanceCents: number;
      aprBasisPoints: number;
      minPaymentCents: number;
      payoffStrategy?: "avalanche" | "snowball";
      accountId?: string | null;
      /** Freedom-classification override; "auto"/null clears it (stored NULL). */
      treatment?: "auto" | "payoff" | "strategic" | null;
    }) => request<{ id: string }>("/api/debts", { method: "POST", body: body as Json }),
    update: (id: string, patch: Json) =>
      request<Json>(`/api/debts/${id}`, { method: "PATCH", body: patch }),
    remove: (id: string) => request<void>(`/api/debts/${id}`, { method: "DELETE" }),
    /** `amount` is integer cents; positive REDUCES the balance. */
    pay: (id: string, body: { amount: number; note?: string | null }) =>
      request<Json>(`/api/debts/${id}/pay`, { method: "POST", body: body as Json }),
    /** Edit one payment ledger entry (unlinked debts only). `amount` is
     *  integer cents (positive = a payment that reduced the balance). */
    updatePayment: (debtId: string, entryId: string, body: { amount: number; note?: string | null }) =>
      request<Json>(`/api/debts/${debtId}/pay/${entryId}`, { method: "PATCH", body: body as Json }),
    deletePayment: (debtId: string, entryId: string) =>
      request<Json>(`/api/debts/${debtId}/pay/${entryId}`, { method: "DELETE" }),
  },

  insights: {
    recurring: () => request<RecurringResponse>("/api/insights/recurring"),
    wealthBuilding: () => request<WealthBuildingResponse>("/api/wealth-building"),
    /** Deterministic current-vs-3-month-average anomaly cards (max 5). */
    spending: () => request<SpendingInsightsResponse>("/api/insights/spending"),
    /** Weekly AI insight card (7-day KV cache server-side). `methodName` =
     *  method badge; absent on older servers/caches. */
    latest: () =>
      request<{ insight: string; insightType: string; generatedAt: string; dismissed: boolean; methodName?: string | null }>(
        "/api/insights/latest",
      ),
    dismissLatest: () => request<Json>("/api/insights/latest", { method: "DELETE" }),
  },

  wins: {
    /** This week's detected win (shared across the household; dismissal per-user). */
    latest: () =>
      request<{
        win: { winType: string; winTitle: string; winNarrative: string; weekStart: string } | null;
        dismissed: boolean;
      }>("/api/wins/latest"),
    dismiss: () => request<Json>("/api/wins/latest", { method: "DELETE" }),
  },

  /** The Progress surface: weekly health-score trend, tolerance-banded
   *  streaks (green weeks, months under budget), recent wins, and the badge
   *  shelf. Same payload backs the dashboard's HealthScoreCard preview and
   *  the full /progress screen — share the query key so the preview's fetch
   *  warms the screen's cache. */
  progress: {
    get: () => request<ProgressResponse>("/api/progress"),
  },

  /** Post-onboarding setup checklist — mobile mirror of the web dashboard's
   *  GettingStartedChecklist (DashboardBelowFold.tsx). Items are computed
   *  server-side; dismiss is a body-less POST. */
  gettingStarted: {
    get: () => request<GettingStartedResponse>("/api/getting-started"),
    dismiss: () => request<Json>("/api/getting-started", { method: "POST", body: {} }),
  },

  /** Weekly round-up opportunity — mirrors the web dashboard's RoundupCard.
   *  "Applying" it goes through the existing goal-contribution endpoint
   *  (api.goals.contribute below) — no bank money moves, it just records a
   *  savings_goal_contributions row. */
  roundup: {
    get: () => request<RoundupResponse>("/api/roundup"),
  },

  ask: {
    /** AI "Ask Compound" — Workers-AI classify→answer pipeline over the
     *  user's own data slices (lib/ai/ask.ts). Always 200 with a plain-text
     *  answer once past validation; off-topic/failed turns return canned
     *  redirect/fallback strings. Stateless — no history sent or stored. */
    question: (question: string) =>
      request<AskResponse>("/api/ask", {
        method: "POST",
        body: { question },
      }),
  },

  feedback: {
    /** Thumbs up/down tuning signal for an AI surface (2026-07-14,
     *  app/api/feedback/route.ts) — writes an Analytics Engine metric only,
     *  no PII beyond a truncated free-text context. Callers should fire this
     *  and forget: a failure here should never block or error the surface
     *  the feedback was about. */
    submit: (body: { surface: "txn_search" | "blog_answer" | "ask"; verdict: "up" | "down"; context?: string }) =>
      request<{ ok: true }>("/api/feedback", { method: "POST", body: body as Json }),
  },

  bills: {
    /** Recurring bills + income (lib/recurring) — the bill-reminders surface. */
    list: () => request<BillsResponse>("/api/bills"),
  },

  recurring: {
    /** Mirror of the web bills-page override actions. `exclude` = "this
     *  isn't a bill"; `clear` = undo every override for the merchant;
     *  `set_frequency` pins the cadence (months XOR days; neither = back to
     *  auto/monthly); `snooze_stale` dismisses the "Possibly cancelled"
     *  badge for one detection cycle (frequencyMonths REQUIRED — the
     *  merchant's known cadence; the snooze window derives from it). The
     *  server normalizes the merchant key. Stable error code:
     *  invalid_frequency. */
    setOverride: (body: {
      merchantKey: string;
      op: "exclude" | "clear" | "set_frequency" | "snooze_stale";
      frequencyMonths?: number;
      frequencyDays?: number;
    }) =>
      request<{ ok: boolean }>("/api/recurring/overrides", {
        method: "POST",
        body: body as Json,
      }),
  },

  forecast: {
    /** 12-week cash-flow projection — same builder as the web page. */
    get: () =>
      request<{
        liquidCents: number;
        lowBalanceCents: number;
        hasData: boolean;
        todayIso: string;
        moreLowWeeks: number;
        narratives: Record<string, string>;
        discretionary: { weeklyAvgCents: number; weeklyStddevCents: number; weeksObserved: number };
        wealthContributions: { savingMonthlyCents: number; investingMonthlyCents: number; totalMonthlyCents: number };
        /** Method-committed monthly amounts (informational overlay). Optional
         *  — absent on older servers and for methods with no commitment. */
        methodCommitments?: {
          methodName: string;
          items: Array<{ label: string; monthlyCents: number }>;
        } | null;
        goalContribs: Array<{ goalId: string; goalName: string; monthlyAvgCents: number }>;
        /** Planned events for the manage list (monthly events arrive expanded
         *  one row per in-window occurrence, sharing the base id — dedupe by
         *  id before rendering). Optional so an app build against an older
         *  server payload degrades to read-only. */
        plannedEvents?: {
          id: string;
          kind: "expense" | "income";
          label: string;
          amountCents: number;
          occursOn: string;
          recurrence: "none" | "monthly";
        }[];
        weeks: Array<{
          weekLabel: string;
          startDate: string;
          endDate: string;
          /** logoUrl = Plaid Enrich merchant logo (render via MerchantAvatar
           *  with `icon` as fallback). Optional — absent on older servers. */
          bills: Array<{ key: string; merchant: string; icon: string; cents: number; logoUrl?: string | null }>;
          income: Array<{ key: string; source: string; icon: string; cents: number; logoUrl?: string | null }>;
          plannedExpenses: Array<{ id: string; label: string; cents: number; occursOn: string }>;
          plannedIncome: Array<{ id: string; label: string; cents: number; occursOn: string }>;
          goalOutflowCents: number;
          wealthOutflowCents: number;
          discretionaryCents: number;
        }>;
      }>("/api/forecast"),
    /** Plan a one-off/monthly cash event ("vet bill in March") — the mirror
     *  of the web forecast page's Plan-an-Event modal. `amountCents` is a
     *  positive integer; `occursOn` is YYYY-MM-DD. Stable error code:
     *  event_cap_reached (100-event ceiling). */
    createPlannedEvent: (body: {
      kind: "expense" | "income";
      label: string;
      amountCents: number;
      occursOn: string;
      recurrence?: "none" | "monthly";
      note?: string | null;
    }) =>
      request<{ id: string }>("/api/forecast/planned-events", {
        method: "POST",
        body: body as Json,
      }),
    /** Remove a planned event (household members may remove each other's). */
    deletePlannedEvent: (id: string) =>
      request<{ ok: true }>(`/api/forecast/planned-events/${id}`, { method: "DELETE" }),
  },

  paySchedule: {
    get: () =>
      request<{
        schedule: {
          frequency: "weekly" | "biweekly" | "semimonthly" | "monthly";
          anchorDate: string;
          amountCents: number | null;
        } | null;
      }>("/api/pay-schedule"),
    put: (body: {
      frequency: "weekly" | "biweekly" | "semimonthly" | "monthly";
      anchorDate: string;
      amountCents?: number | null;
    }) => request<Json>("/api/pay-schedule", { method: "PUT", body: body as Json }),
    remove: () => request<void>("/api/pay-schedule", { method: "DELETE" }),
  },

  interest: {
    /** Interest Paid summary — the same aggregation as the web /app/interest
     *  page (lib/interest/summary.ts). Clients derive sorting / MoM / refi
     *  candidates from the payload. */
    summary: () => request<InterestSummaryResponse>("/api/interest"),
  },

  /** HSA vault (migration 0144) — the shoebox for qualified medical expenses
   *  paid out of pocket, tracked as future tax-free reimbursement claims.
   *  Compound Plus feature end to end (402 `plus_required` on base tier).
   *  REST-only (no Server Action twin, the receipts rule) — see
   *  app/api/hsa/vault + app/api/hsa/reimbursables[/[id]] on the server. */
  hsa: {
    /** Summary (headline totals + tagged HSA account balances) + the claim
     *  list in one shot. */
    vault: () => request<HsaVaultResponse>("/api/hsa/vault"),
    /** Tag an expense as HSA-reimbursable. Two shapes: `transactionId` set
     *  rides a settled household EXPENSE (amountCents defaults to the txn
     *  amount, overridable DOWN to the eligible portion; serviceDate/provider
     *  default from the transaction); omitted = a manual/cash entry
     *  (serviceDate required). `attachmentId` is evidence — must be a
     *  receipt already on the same transaction. Stable codes: `plus_required`
     *  (402) | `already_tagged` (409) | `bad_transaction` | `bad_amount` |
     *  `bad_attachment`. */
    createReimbursable: (input: {
      transactionId?: string;
      attachmentId?: string;
      amountCents: number;
      serviceDate?: string; // YYYY-MM-DD — required for manual entries
      provider?: string;
      notes?: string;
    }) => request<{ id: string }>("/api/hsa/reimbursables", { method: "POST", body: input as Json }),
    /** Edit a claim's fields and/or flip its status (unreimbursed ↔
     *  reimbursed — marking reimbursed stamps `reimbursedAt`, undoing clears
     *  it). Household members may edit each other's claims (shared household
     *  resource, goals rule). */
    updateReimbursable: (
      id: string,
      patch: {
        amountCents?: number;
        serviceDate?: string;
        provider?: string | null;
        notes?: string | null;
        status?: "unreimbursed" | "reimbursed";
      },
    ) => request<{ ok: true }>(`/api/hsa/reimbursables/${id}`, { method: "PATCH", body: patch as Json }),
    /** Remove a mistaken tag — the transaction + receipt are left untouched. */
    deleteReimbursable: (id: string) =>
      request<{ ok: true }>(`/api/hsa/reimbursables/${id}`, { method: "DELETE" }),
  },

  taxInputs: {
    /** Upsert per-year tax inputs (1098 amounts etc.). Despite the *Cents
     *  field names, the server's preprocessor accepts DOLLAR strings/numbers
     *  ("1,234.56") and stores cents — send dollars like the web forms do;
     *  null clears a field. */
    put: (body: {
      taxYear: number;
      mortgageInterest1098Cents?: string | number | null;
      studentLoanInterest1098ECents?: string | number | null;
    }) => request<{ ok: boolean }>("/api/tax-inputs", { method: "PUT", body: body as Json }),
  },

  taxSummary: {
    /** Deductible-spend rollup by tax line for one calendar year. */
    get: (year: number) =>
      request<{
        year: number;
        totalDeductibleCents: number;
        totalSavingsCents: number;
        marginalRateBp: number;
        lines: Array<{
          taxLine: string;
          label: string;
          totalCents: number;
          estSavingsCents: number;
          txCount: number;
        }>;
      }>(`/api/tax-summary${q({ year })}`),
  },

  transactionLinks: {
    /** Auto-apply rule: payments at `merchant` reduce a debt / fund a goal. */
    create: (body: {
      targetKind: "debt" | "goal";
      targetId: string;
      merchant: string;
      applyMode?: "full" | "fixed" | "principal";
      fixedAmountCents?: number | null;
    }) => request<{ id: string; pattern: string }>("/api/transaction-links", {
      method: "POST",
      body: body as Json,
    }),
  },

  netWorth: {
    /** Latest two monthly snapshots — drives the "vs last month" trend.
     *  Pass `historyMonths` (1–24) to also get the oldest→newest `history`
     *  array for the net-worth screen's trend list. */
    snapshots: (historyMonths?: number) =>
      request<NetWorthSnapshotsResponse>(
        `/api/net-worth/snapshot${q({ history: historyMonths })}`,
      ),
    /** Record this month's snapshot (mobile calls once per launch +
     *  on dashboard pull-to-refresh; idempotent upsert per month). */
    recordSnapshot: (body: { netWorthCents: number; assetsCents: number; debtsCents: number }) =>
      request<{ month: string }>("/api/net-worth/snapshot", { method: "POST", body: body as unknown as Json }),
  },

  reports: {
    list: () => request<MonthlyReportsListResponse>("/api/reports/monthly"),
    get: (month: string) => request<MonthlyReportResponse>(`/api/reports/monthly/${month}`),
    /** Absolute URL of the stored PDF (month = YYYY-MM). The caller downloads
     *  it with FileSystem + a Bearer header (see lib/share-pdf.ts) — fetch()
     *  can't hand a binary to the share sheet. 404 = no PDF for that month. */
    pdfUrl: (month: string) => `${BASE_URL}/api/reports/monthly/${month}/pdf`,
  },

  wrapped: {
    /** Year-in-review stats (growth WS-14). Omitting year = the server's
     *  currentWrappedYear (previous year through January, like web). */
    get: (year?: number) => request<AnnualWrappedResponse>(`/api/wrapped${q({ year })}`),
    /** The caller's active public share link, or { share: null }. */
    getShare: (year?: number) =>
      request<WrappedShareStateResponse>(`/api/wrapped/share${q({ year })}`),
    /** Create (or return the existing) public share link — the frozen,
     *  whitelisted milestones-only page. Stable code on 409:
     *  `wrapped_not_ready` (< 3 active months). */
    createShare: (year?: number) =>
      request<WrappedShareStateResponse>("/api/wrapped/share", {
        method: "POST",
        body: year !== undefined ? { year } : {},
      }),
    /** Revoke the active link — the public page 404s immediately. */
    revokeShare: (year?: number) =>
      request<WrappedShareRevokeResponse>(`/api/wrapped/share${q({ year })}`, {
        method: "DELETE",
      }),
  },

  milestones: {
    /** This month's net-worth milestone banner (null when none). */
    netWorth: () => request<NetWorthMilestoneResponse>("/api/milestones/net-worth"),
    dismissNetWorth: (key: string) =>
      request<Json>(`/api/milestones/net-worth${q({ key })}`, { method: "DELETE" }),
  },

  invoices: {
    /** Coach-issued bills for the signed-in CLIENT (read projection, newest
     *  first). v1 track-only + store-safe: payment happens on the coach's own
     *  external pay link, never in-app — mobile renders these read-only. */
    list: () => request<CoachInvoicesResponse>("/api/invoices"),
  },

  notifications: {
    list: () => request<NotificationsResponse>("/api/notifications"),
    /** Short-lived token + wsUrl for the NotificationHub realtime socket. */
    streamToken: () =>
      request<{ token: string; wsUrl: string; expiresInSeconds: number }>(
        "/api/notifications/token",
      ),
    markRead: (id: string) =>
      request<Json>(`/api/notifications/${id}`, { method: "PATCH", body: { read: true } }),
    dismiss: (id: string) => request<Json>(`/api/notifications/${id}`, { method: "DELETE" }),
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
    invite: (email: string, householdName?: string) =>
      request<{ ok: boolean }>("/api/household/invite", {
        method: "POST",
        body: { email, ...(householdName ? { householdName } : {}) },
      }),
    removeMember: (memberId: string) =>
      request<{ ok: boolean }>("/api/household/members", {
        method: "DELETE",
        body: { memberId },
      }),
    /** Member-initiated exit (Gap 2). Owners get 400 `owner_cannot_leave`. */
    leave: () => request<{ ok: boolean }>("/api/household/leave", { method: "POST" }),
  },

  profile: {
    get: () => request<ProfileResponse>("/api/profile"),
    update: (patch: ProfilePatch) =>
      request<Json>("/api/profile", { method: "PATCH", body: patch as Json }),
    /** Multipart upload — the server resizes to 128px WebP + stores in R2.
     *  `uri` is a local file uri from expo-image-picker. */
    uploadAvatar: async (uri: string, mimeType: string) => {
      const token = await getAccessToken();
      const form = new FormData();
      // RN's FormData file part — not a web File object.
      form.append("image", {
        uri,
        name: `avatar.${mimeType.split("/")[1] ?? "jpg"}`,
        type: mimeType,
      } as unknown as Blob);
      const response = await fetch(`${BASE_URL}/api/profile/avatar`, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      if (!response.ok) {
        let body: { error?: string; code?: string } = {};
        try { body = (await response.json()) as typeof body; } catch { /* non-JSON */ }
        throw new ApiError(response.status, body.code ?? "unknown", body.error ?? `HTTP ${response.status}`);
      }
      return (await response.json()) as { url: string; key: string; bytes: number };
    },
    deleteAvatar: () => request<{ ok: boolean }>("/api/profile/avatar", { method: "DELETE" }),
  },

  onboarding: {
    /** Marks ACCOUNT onboarding complete (profiles.onboarding_completed_at);
     *  first call MUST carry acceptedTerms (the mobile flow has no separate
     *  accept-terms step — the server records legal acceptance inline).
     *  Budget-method setup completion is separate (the method flows below). */
    complete: (acceptedTerms: boolean) =>
      request<Json>("/api/onboarding/complete", { method: "POST", body: { acceptedTerms } }),
    /** Persist the profile-step survey (biggest money stress + emergency-fund
     *  status) and mirror the income onto profiles.monthly_income_cents.
     *  Mirrors the web wizard's saveOnboardingAnswers. Name/household/income
     *  themselves go through PATCH /api/profile. */
    answers: (body: OnboardingAnswersBody) =>
      request<Json>("/api/onboarding/answers", { method: "POST", body: body as unknown as Json }),
  },

  // ── Budget methods (Gap 3 — REST-first surface from Sprints 1–5) ─────────
  budgetMethod: {
    /** The consumer's resolved method + setup state — useBudgetMethod()'s
     *  source (settings card + dashboard routing + partner view). */
    settings: () => request<BudgetMethodSettingsResponse>("/api/budget-method"),
    /** Analytics method lens — current-month spend in the method's own
     *  terms. `lens: null` for zero-based/custom (their dashboards already
     *  itemize per bucket) and incomplete setups. */
    methodLens: () => request<MethodLensResponse>("/api/analytics/method-lens"),
    /** Method picker cards (locked custom carries `unavailableReason`). */
    picker: () => request<MethodPickerResponse>("/api/onboarding/method"),
    /** New-user selection — creates the budget_setup row (completed_at NULL).
     *  `acceptedTerms` forwards the welcome-step checkbox so the server can
     *  record consent now and finish onboarding atomically when method setup
     *  completes (keeps onboarding_completed_at from lagging
     *  budget_setup.completed_at). Stable codes: method_unavailable |
     *  method_locked | already_complete | owner_only. */
    select: (budgetMethod: BudgetMethodWire, acceptedTerms?: boolean) =>
      request<{ saved: boolean; budgetMethod: BudgetMethodWire }>("/api/onboarding/method", {
        method: "POST",
        body: { budgetMethod, acceptedTerms },
      }),
    /** Existing-user migration (welcome-back interstitial) — same gating as
     *  select but audited separately. */
    initialize: (budgetMethod: BudgetMethodWire) =>
      request<BudgetMethodInitializeResponse>("/api/budget-method/initialize", {
        method: "POST",
        body: { budgetMethod },
      }),
    /** Archive the current setup and start the new method. Stable codes:
     *  coach_controls_method (403) | same_method | method_unavailable. */
    change: (budgetMethod: BudgetMethodWire) =>
      request<BudgetMethodChangeResponse>("/api/budget-method/change", {
        method: "POST",
        body: { budgetMethod },
      }),
    /** Restore-offer data for the active (incomplete) setup's method. */
    restorable: () =>
      request<BudgetMethodRestorableResponse>("/api/budget-method/restorable"),
    /** Un-archive a prior completed setup. Stable codes: not_found |
     *  not_restorable | method_mismatch | already_complete | stale_buckets
     *  (custom, 409 — re-POST with force after the user confirms). */
    restore: (archivedSetupId: string, force = false) =>
      request<BudgetMethodRestoreResponse>("/api/budget-method/restore", {
        method: "POST",
        body: { archivedSetupId, force },
      }),

    // ── Budget targets editor (Gap 13 — post-setup edits) ────────────────
    targets: {
      /** Method-aware edit state for the Budget targets screens. */
      state: () => request<BudgetTargetsStateResponse>("/api/settings/budget"),
      /** Stable codes: income_invalid (≤ $0) | setup_missing | owner_only |
       *  income_synced (income comes from the profile take-home — edit it
       *  on the Profile screen instead). */
      updateIncome: (monthlyIncomeCents: number) =>
        request<Json>("/api/settings/budget/income", {
          method: "PATCH",
          body: { monthlyIncomeCents },
        }),
      savePlanAheadDaytoday: (daytodayBudgetCents: number) =>
        request<Json>("/api/settings/budget/three-buckets/daytoday", {
          method: "POST",
          body: { daytodayBudgetCents },
        }),
      /** Stable code: percentages_invalid (sum ≠ 100). */
      saveFiftyThirtyTwentyPercentages: (needsPct: number, wantsPct: number, savingsPct: number) =>
        request<Json>("/api/settings/budget/fifty-thirty-twenty/percentages", {
          method: "POST",
          body: { needsPct, wantsPct, savingsPct },
        }),
      saveFiftyThirtyTwentyCategories: (
        categories: { bucket: FiftyThirtyTwentyBucketWire; name: string; sortOrder: number }[],
      ) =>
        request<Json>("/api/settings/budget/fifty-thirty-twenty/categories", {
          method: "POST",
          body: { categories },
        }),
      addZeroBasedCategory: (category: {
        name: string;
        categoryGroup: string;
        monthlyBudgetCents: number;
        sortOrder: number;
      }) =>
        request<{ saved: boolean; id: string; incomeAssignedCents: number }>(
          "/api/settings/budget/zero-based/categories",
          { method: "POST", body: category },
        ),
      updateZeroBasedCategory: (
        categoryId: string,
        patch: { name?: string; categoryGroup?: string; monthlyBudgetCents?: number; sortOrder?: number },
      ) =>
        request<Json>(`/api/settings/budget/zero-based/categories/${categoryId}`, {
          method: "PATCH",
          body: patch,
        }),
      /** Soft delete. With current-month transactions and no decision the
       *  server returns 409 `transactions_mapped` (+ count) — re-call with
       *  { reassignTo } or { orphan: true }. */
      deleteZeroBasedCategory: (
        categoryId: string,
        decision?: { reassignTo?: string; orphan?: boolean },
      ) =>
        request<ZeroBasedCategoryDeleteResponse>(
          `/api/settings/budget/zero-based/categories/${categoryId}`,
          { method: "DELETE", body: decision ?? {} },
        ),
      /** Envelope post-setup edits — a funding change applies from NEXT month
       *  (the current month's ledger snapshot is frozen). Stable codes:
       *  method_mismatch | envelope_not_found | too_many_envelopes | owner_only. */
      addEnvelope: (envelope: { name: string; monthlyFundingCents: number }) =>
        request<{ saved: boolean; id: string }>("/api/settings/budget/envelope/envelopes", {
          method: "POST",
          body: envelope,
        }),
      updateEnvelope: (
        envelopeId: string,
        patch: { name?: string; monthlyFundingCents?: number },
      ) =>
        request<Json>(`/api/settings/budget/envelope/envelopes/${envelopeId}`, {
          method: "PATCH",
          body: patch,
        }),
      /** Always a soft delete — history and mappings are kept ("Archived envelope"). */
      archiveEnvelope: (envelopeId: string) =>
        request<Json>(`/api/settings/budget/envelope/envelopes/${envelopeId}`, {
          method: "DELETE",
        }),
      /** Bucket → goal/debt link (migration 0099): transactions mapped into
       *  the bucket auto-apply to the target; remapping away reverses.
       *  Owner-only; targets must be manual (no linked account). Stable
       *  codes: owner_only | method_mismatch | bucket_not_found |
       *  target_not_linkable | link_not_found. */
      setBucketLink: (link: {
        method: "envelope" | "zero_based";
        bucketId: string;
        targetKind: "debt" | "goal";
        targetId: string;
        applyMode?: "full" | "fixed" | "principal";
        fixedAmountCents?: number | null;
      }) =>
        request<MethodBucketLinkSaveResponse>("/api/settings/budget/method-links", {
          method: "POST",
          body: link,
        }),
      removeBucketLink: (method: "envelope" | "zero_based", bucketId: string) =>
        request<Json>("/api/settings/budget/method-links", {
          method: "DELETE",
          body: { method, bucketId },
        }),
    },

    planAhead: {
      /** Recurring charges detected from the ledger — candidate fixed bills. */
      detectedFixedBills: () =>
        request<DetectedFixedBillsResponse>("/api/onboarding/fixed-bills"),
      saveFixedBills: (bills: { merchantName: string; amountCents: number; dueDay: number | null }[]) =>
        request<Json>("/api/onboarding/fixed-bills", { method: "POST", body: { bills } }),
      daytodayAverage: () =>
        request<DaytodayAverageResponse>("/api/onboarding/daytoday-average"),
      saveDaytodayBudget: (daytodayBudgetCents: number) =>
        request<Json>("/api/onboarding/daytoday-budget", {
          method: "POST",
          body: { daytodayBudgetCents },
        }),
      saveSinkingFunds: (
        funds: { name: string; monthlyContributionCents: number; annualTargetCents: number }[],
      ) => request<Json>("/api/onboarding/sinking-funds", { method: "POST", body: { funds } }),
      summary: () => request<OnboardingSummaryResponse>("/api/onboarding/summary"),
      saveIncome: (monthlyIncomeCents: number) =>
        request<Json>("/api/onboarding/summary", { method: "POST", body: { monthlyIncomeCents } }),
      complete: () =>
        request<Json>("/api/onboarding/three-buckets/complete", { method: "POST", body: {} }),
    },

    zeroBased: {
      saveIncome: (monthlyIncomeCents: number) =>
        request<Json>("/api/onboarding/zero-based/income", {
          method: "POST",
          body: { monthlyIncomeCents },
        }),
      setupState: () =>
        request<ZeroBasedSetupStateResponse>("/api/onboarding/zero-based/categories"),
      saveCategories: (
        categories: { name: string; group: string; monthlyBudgetCents: number; sortOrder: number }[],
      ) =>
        request<Json>("/api/onboarding/zero-based/categories", {
          method: "POST",
          body: { categories },
        }),
      /** Stable codes: income_missing | income_mismatch (assigned ≠ income). */
      complete: () =>
        request<Json>("/api/onboarding/zero-based/complete", { method: "POST", body: {} }),
      /** Dashboard payload; the GET runs the lazy AI mapping pass —
       *  `skipMapping` (?map=0) for the cheap re-read after a manual assign. */
      summary: (skipMapping = false) =>
        request<ZeroBasedSummaryResponse>(`/api/zero-based/summary${skipMapping ? "?map=0" : ""}`, {
          expectStatuses: [404],
        }),
      mapTransaction: (transactionId: string, categoryId: string) =>
        request<Json>("/api/zero-based/mappings", {
          method: "POST",
          body: { transactionId, categoryId },
        }),
    },

    envelope: {
      saveIncome: (monthlyIncomeCents: number) =>
        request<Json>("/api/onboarding/envelope/income", {
          method: "POST",
          body: { monthlyIncomeCents },
        }),
      setupState: () =>
        request<EnvelopeSetupStateResponse>("/api/onboarding/envelope/envelopes"),
      saveEnvelopes: (
        envelopes: { name: string; color: string | null; monthlyFundingCents: number; sortOrder: number }[],
      ) =>
        request<Json>("/api/onboarding/envelope/envelopes", {
          method: "POST",
          body: { envelopes },
        }),
      /** Stable codes: income_missing | envelopes_missing | already_complete. */
      complete: () =>
        request<Json>("/api/onboarding/envelope/complete", { method: "POST", body: {} }),
      /** Dashboard payload; the GET is the LAZY MONTH-ROLL trigger and runs
       *  the lazy AI mapping pass — `skipMapping` (?map=0) for the cheap
       *  re-read after a manual assign. carryInCents MAY BE NEGATIVE. */
      summary: (skipMapping = false) =>
        request<EnvelopeSummaryResponse>(`/api/envelope/summary${skipMapping ? "?map=0" : ""}`, {
          expectStatuses: [404],
        }),
      mapTransaction: (transactionId: string, envelopeId: string) =>
        request<Json>("/api/envelope/mappings", {
          method: "POST",
          body: { transactionId, envelopeId },
        }),
      /** Remove a transaction's envelope mapping entirely (back to the
       *  "needs an envelope" queue). Idempotent — { removed: false } when it
       *  was already unmapped. */
      unmapTransaction: (transactionId: string) =>
        request<Json>("/api/envelope/mappings", {
          method: "DELETE",
          body: { transactionId },
        }),
    },

    fiftyThirtyTwenty: {
      saveIncome: (monthlyIncomeCents: number) =>
        request<Json>("/api/onboarding/fifty-thirty-twenty/income", {
          method: "POST",
          body: { monthlyIncomeCents },
        }),
      /** INTEGER percentages that must sum to exactly 100 (stable code
       *  percentages_invalid). */
      savePercentages: (needsPct: number, wantsPct: number, savingsPct: number) =>
        request<Json>("/api/onboarding/fifty-thirty-twenty/percentages", {
          method: "POST",
          body: { needsPct, wantsPct, savingsPct },
        }),
      setupState: () =>
        request<FiftyThirtyTwentySetupStateResponse>("/api/onboarding/fifty-thirty-twenty/categories"),
      saveCategories: (
        categories: { bucket: FiftyThirtyTwentyBucketWire; name: string; sortOrder: number }[],
      ) =>
        request<Json>("/api/onboarding/fifty-thirty-twenty/categories", {
          method: "POST",
          body: { categories },
        }),
      complete: () =>
        request<Json>("/api/onboarding/fifty-thirty-twenty/complete", { method: "POST", body: {} }),
      summary: (skipMapping = false) =>
        request<FiftyThirtyTwentySummaryResponse>(
          `/api/fifty-thirty-twenty/summary${skipMapping ? "?map=0" : ""}`,
          { expectStatuses: [404] },
        ),
      mapTransaction: (transactionId: string, bucket: FiftyThirtyTwentyBucketWire) =>
        request<Json>("/api/fifty-thirty-twenty/mappings", {
          method: "POST",
          body: { transactionId, bucket },
        }),
    },

    custom: {
      /** The coach's active template framed for setup (409 no_coach_template
       *  when the caller has no qualifying coach). */
      setupState: () => request<CustomSetupStateResponse>("/api/onboarding/custom/template"),
      saveIncome: (monthlyIncomeCents: number) =>
        request<Json>("/api/onboarding/custom/income", {
          method: "POST",
          body: { monthlyIncomeCents },
        }),
      /** Stable codes: income_missing | targets_invalid | allocation_mismatch |
       *  no_coach_template. */
      complete: (targets: { bucketId: string; targetValueCents: number }[]) =>
        request<Json>("/api/onboarding/custom/complete", { method: "POST", body: { targets } }),
      summary: (skipMapping = false) =>
        request<CustomSummaryResponse>(`/api/custom/summary${skipMapping ? "?map=0" : ""}`, {
          expectStatuses: [404],
        }),
      mapTransaction: (transactionId: string, bucketId: string) =>
        request<Json>("/api/custom/mappings", {
          method: "POST",
          body: { transactionId, bucketId },
        }),
    },

    /** Ledger-category→bucket links (migration 0098) — the single-dropdown
     *  unification. The method is the budget's RESOLVED method server-side
     *  (the client never names it). create overwrites (last-write-wins per
     *  category) and back-applies to the owner's current-month unmapped
     *  transactions of that category. */
    methodLinks: {
      list: () => request<MethodLinksResponse>("/api/method-links"),
      create: (categoryId: string, targetId: string) =>
        request<MethodLinkSaveResponse>("/api/method-links", {
          method: "POST",
          body: { categoryId, targetId },
        }),
      remove: (categoryId: string) =>
        request<Json>("/api/method-links", {
          method: "DELETE",
          body: { categoryId },
        }),
    },

    payYourselfFirst: {
      saveIncome: (monthlyIncomeCents: number) =>
        request<Json>("/api/onboarding/pay-yourself-first/income", {
          method: "POST",
          body: { monthlyIncomeCents },
        }),
      setupState: () =>
        request<PayYourselfFirstSetupStateResponse>("/api/onboarding/pay-yourself-first/savings-target"),
      /** value = cents when fixed_amount, integer 1–95 when percentage.
       *  Stable codes: income_missing | target_invalid | target_exceeds_income. */
      saveSavingsTarget: (type: PayYourselfFirstTargetTypeWire, value: number) =>
        request<Json>("/api/onboarding/pay-yourself-first/savings-target", {
          method: "POST",
          body: { savings_target_type: type, savings_target_value: value },
        }),
      /** Stable codes: income_missing | target_missing. */
      complete: () =>
        request<Json>("/api/onboarding/pay-yourself-first/complete", { method: "POST", body: {} }),
      summary: () =>
        request<PayYourselfFirstSummaryResponse>("/api/pay-yourself-first/summary", {
          expectStatuses: [404],
        }),
      /** Flag/unflag a transaction for coach review — PYF's one
       *  per-transaction action (no categorization, by design). */
      flagTransaction: (transactionId: string, flagged: boolean) =>
        request<Json>("/api/pay-yourself-first/flag", {
          method: "POST",
          body: { transactionId, flagged },
        }),
      dismissUpgradePrompt: () =>
        request<Json>("/api/pay-yourself-first/upgrade-prompt/dismiss", { method: "POST", body: {} }),
    },
  },

  // NOTE: there is intentionally NO billing API surface on mobile (2026-06-24).
  // Compound subscriptions are purchased/managed on the web only. Apple App
  // Review 3.1.1/3.1.3 and Google Play Billing forbid selling — or linking out
  // to an external checkout/portal for — an in-app digital subscription that
  // isn't sold through native IAP, and we have no native IAP. The app is
  // login-only past the subscription gate (see app/(app)/_layout.tsx Paywall)
  // and the subscription settings screen is read-only. Do NOT add checkout /
  // portal / change-plan calls here or wire a purchase CTA into any screen
  // without first taking Apple's External Link Account entitlement / Google's
  // external-offers program (or shipping native IAP).

  analytics: {
    event: (event: string, metadata?: Record<string, string>, value?: number) =>
      request<Json>("/api/analytics/event", { method: "POST", body: { event, metadata, value } }),
  },

  account: {
    /** Schedules account deletion (grace window server-side). Step-up
     *  gated — 401 code `step_up_required` means run ensureStepUp first. */
    requestDeletion: () =>
      request<Json>("/api/account/delete", { method: "POST", body: {} }),
    /** Queue a full data export (json|csv). Step-up gated. The file is
     *  emailed + downloadable at /api/account/export/[id]/download. */
    requestExport: (format: "json" | "csv") =>
      request<{ ok: boolean; exportId: string }>("/api/account/export", {
        method: "POST",
        body: { format },
      }),
  },

  auth: {
    /** Mint a bearer step-up proof from a fresh totp `amr` claim. Stable
     *  error codes: mfa_not_enrolled | mfa_required | unavailable. */
    stepUp: () =>
      request<{ token: string; expiresInMs: number }>("/api/auth/step-up", {
        method: "POST",
        body: {},
      }),
    recoveryCodeStatus: () => request<{ unused: number }>("/api/auth/recovery-codes"),
    /** Regenerate recovery codes (step-up gated; returns codes ONCE). */
    regenerateRecoveryCodes: () =>
      request<{ codes: string[] }>("/api/auth/recovery-codes", { method: "POST", body: {} }),
    /** Remove the caller's verified TOTP factor(s). Step-up gated server-side
     *  (never call supabase.auth.mfa.unenroll directly — that skips the gate).
     *  Stable codes: step_up_required | mfa_not_enrolled. */
    unenrollMfa: () =>
      request<{ ok: boolean }>("/api/auth/mfa/unenroll", { method: "POST", body: {} }),
  },

  sessions: {
    list: () =>
      request<{
        sessions: Array<{
          id: string;
          createdAt: string;
          lastActiveAt: string;
          ip: string | null;
          deviceLabel: string | null;
          userAgent: string | null;
          isCurrent: boolean;
        }>;
      }>("/api/sessions"),
    /** Step-up gated. Stable codes: step_up_required | current_session. */
    revoke: (id: string) => request<{ ok: boolean }>(`/api/sessions/${id}`, { method: "DELETE" }),
    revokeOthers: () =>
      request<{ ok: boolean; revoked: number }>("/api/sessions/revoke-others", {
        method: "POST",
        body: {},
      }),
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

  // ── Client side of coach workflows ──────────────────────────────────────
  actionItems: {
    /** Items the caller's coach assigned to THEM. */
    list: () =>
      request<{ items: ActionItem[] }>("/api/action-items"),
    setStatus: (id: string, status: "open" | "done") =>
      request<{ ok: boolean }>(`/api/action-items/${id}`, {
        method: "PATCH",
        body: { status },
      }),
  },

  assignments: {
    /** Homework the caller's coach assigned to THEM (dismissed hidden). */
    list: () => request<AssignmentsResponse>("/api/assignments"),
    /** Flip done/open. */
    setStatus: (id: string, status: "open" | "done") =>
      request<{ ok: boolean }>(`/api/assignments/${id}`, {
        method: "PATCH",
        body: { status },
      }),
    /** Write/replace the response note the coach sees. */
    setNote: (id: string, clientNote: string) =>
      request<{ ok: boolean }>(`/api/assignments/${id}`, {
        method: "PATCH",
        body: { clientNote },
      }),
  },

  goalProposals: {
    /** Open proposals from the caller's coach. */
    list: () => request<{ proposals: GoalProposal[] }>("/api/goal-proposals"),
    /** 409 code `already_decided` when raced. Accept returns the new goalId. */
    decide: (id: string, decision: "accept" | "decline") =>
      request<{ ok: boolean; goalId?: string }>(`/api/goal-proposals/${id}`, {
        method: "POST",
        body: { decision },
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
    /** Coach-refers-coach share link + stats (coach-own data — mirrors the
     *  web /coach/settings?tab=refer card). */
    referrals: () => request<CoachReferralsResponse>("/api/coach/referrals"),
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
    /** Absolute URLs for the coach PDF exports (caller shares via
     *  lib/share-pdf.ts with the Bearer header). */
    snapshotPdfUrl: (clientId: string) =>
      `${BASE_URL}/api/coach/clients/${clientId}/snapshot-pdf`,
    complianceExportUrl: (clientId: string) =>
      `${BASE_URL}/api/coach/clients/${clientId}/compliance-export`,
    /** 🔖 session-prep discussion points for one client (coach-private;
     *  synced replacement for the old device-local flags). Every mutation
     *  returns the refreshed list. */
    discussionPoints: {
      list: (clientId: string) =>
        request<DiscussionPointsResponse>(`/api/coach/clients/${clientId}/discussion-points`),
      add: (
        clientId: string,
        point: { itemType: "category" | "transaction"; itemId: string; label: string; detail?: string | null },
      ) =>
        request<DiscussionPointsResponse>(`/api/coach/clients/${clientId}/discussion-points`, {
          method: "PUT",
          body: point,
        }),
      remove: (clientId: string, itemType: "category" | "transaction", itemId: string) =>
        request<DiscussionPointsResponse>(`/api/coach/clients/${clientId}/discussion-points`, {
          method: "DELETE",
          body: { itemType, itemId },
        }),
      clearAll: (clientId: string) =>
        request<DiscussionPointsResponse>(`/api/coach/clients/${clientId}/discussion-points`, {
          method: "DELETE",
          body: { all: true },
        }),
    },
    /** AI pre-session brief (4h server cache; `refresh` forces a regenerate —
     *  rate-limited to 10/min per coach-client pair). */
    getSessionBrief: (clientId: string, refresh = false) =>
      request<SessionBriefResponse>(
        `/api/coach/clients/${clientId}/session-brief${refresh ? "?refresh=1" : ""}`,
      ),
    /** Sponsored-seat usage for the signed-in coach (plan allotment, active
     *  seats, overage count + unit price). */
    getSeats: () => request<CoachSeatUsageResponse>("/api/coach/seats"),
    /** Homework assignments for one client (coach view, incl. dismissed). */
    getAssignments: (clientId: string) =>
      request<AssignmentsResponse>(`/api/coach/clients/${clientId}/assignments`),
    /** Assign homework (title + markdown body + optional YYYY-MM-DD due date). */
    createAssignment: (clientId: string, input: { title: string; body?: string | null; dueDate?: string | null }) =>
      request<{ id: string }>(`/api/coach/clients/${clientId}/assignments`, {
        method: "POST",
        body: input,
      }),
    /** Edit homework fields. */
    updateAssignment: (
      clientId: string,
      assignmentId: string,
      patch: { title?: string; body?: string | null; dueDate?: string | null },
    ) =>
      request<{ ok: boolean }>(`/api/coach/clients/${clientId}/assignments/${assignmentId}`, {
        method: "PATCH",
        body: patch,
      }),
    /** Soft-dismiss homework (hides from the client; never hard-deletes). */
    dismissAssignment: (clientId: string, assignmentId: string) =>
      request<{ ok: boolean }>(`/api/coach/clients/${clientId}/assignments/${assignmentId}`, {
        method: "DELETE",
      }),
    /** Sponsor a connected client's consumer subscription (consumes a seat).
     *  Stable error codes: no_active_coach_subscription, not_connected_client,
     *  already_sponsored, seat_billing_unavailable. */
    sponsorClient: (clientId: string) =>
      request<SponsorshipMutationResponse>(`/api/coach/clients/${clientId}/sponsorship`, {
        method: "POST",
      }),
    /** Revoke a sponsorship (client keeps access for the 14-day grace). */
    revokeSponsorship: (clientId: string) =>
      request<SponsorshipMutationResponse>(`/api/coach/clients/${clientId}/sponsorship`, {
        method: "DELETE",
      }),
    /** Coach-private session notes, newest first. */
    getNotes: (clientId: string) =>
      request<SessionNotesResponse>(`/api/coach/clients/${clientId}/notes`),
    /** AI recap of one note (24h server cache; `summary: null` = no summary
     *  available — render nothing, never an error). */
    getNoteSummary: (clientId: string, noteId: string) =>
      request<NoteSummaryResponse>(
        `/api/coach/clients/${clientId}/notes/${noteId}/summary`,
      ),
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
    // ── Coach workflows (action items / proposals / cadence) ─────────────
    getActionItems: (clientId: string) =>
      request<{ items: ActionItem[] }>(`/api/coach/clients/${clientId}/action-items`),
    createActionItem: (
      clientId: string,
      body: { title: string; detail?: string | null; dueDate?: string | null },
    ) =>
      request<{ id: string }>(`/api/coach/clients/${clientId}/action-items`, {
        method: "POST",
        body: body as Json,
      }),
    updateActionItem: (
      clientId: string,
      itemId: string,
      body: { title?: string; detail?: string | null; dueDate?: string | null; status?: "open" | "done" },
    ) =>
      request<{ ok: boolean }>(`/api/coach/clients/${clientId}/action-items/${itemId}`, {
        method: "PATCH",
        body: body as Json,
      }),
    dismissActionItem: (clientId: string, itemId: string) =>
      request<{ ok: boolean }>(`/api/coach/clients/${clientId}/action-items/${itemId}`, {
        method: "DELETE",
      }),
    getGoalProposals: (clientId: string) =>
      request<{ proposals: GoalProposal[] }>(`/api/coach/clients/${clientId}/goal-proposals`),
    proposeGoal: (
      clientId: string,
      body: { title: string; rationale?: string | null; targetCents: number; targetDate?: string | null; emoji?: string | null },
    ) =>
      request<{ id: string }>(`/api/coach/clients/${clientId}/goal-proposals`, {
        method: "POST",
        body: body as Json,
      }),
    withdrawGoalProposal: (clientId: string, proposalId: string) =>
      request<{ ok: boolean }>(`/api/coach/clients/${clientId}/goal-proposals/${proposalId}`, {
        method: "DELETE",
      }),
    getCadence: (clientId: string) =>
      request<{ cadence: CoachCadence | null }>(`/api/coach/clients/${clientId}/cadence`),
    setCadence: (
      clientId: string,
      body: { cadence: CoachCadence["cadence"]; nextSessionAt?: string | null },
    ) =>
      request<{ ok: boolean }>(`/api/coach/clients/${clientId}/cadence`, {
        method: "PUT",
        body: body as Json,
      }),
    /** Dismiss the "client changed their method — review recommended" banner
     *  (clears the roster's methodChangedAt for this client). */
    acknowledgeMethodChange: (clientId: string) =>
      request<{ acknowledged: boolean }>(`/api/coach/clients/${clientId}/acknowledge-method-change`, {
        method: "POST",
        body: {},
      }),
    /** Post-approval first-run checklist (Gap 10). `should_show: false` →
     *  render nothing; steps auto-complete server-side. */
    getOnboardingProgress: () =>
      request<CoachOnboardingProgressResponse>("/api/coach/onboarding/progress"),
    /** Hide the checklist forever (idempotent). */
    dismissOnboarding: () =>
      request<{ dismissed: boolean }>("/api/coach/onboarding/dismiss", {
        method: "POST",
        body: {},
      }),
    /** Email a client invitation (plan-limit enforced server-side; stable
     *  error codes: client_limit_reached | no_active_coach_subscription |
     *  invite_email_failed). */
    inviteClient: (email: string, personalMessage?: string) =>
      request<{ ok: boolean }>("/api/coach/invites", {
        method: "POST",
        body: { email, ...(personalMessage ? { personalMessage } : {}) },
      }),
    /** The coach's invitations (pending + recent), newest first. */
    listInvites: () => request<CoachInvitationsResponse>("/api/coach/invites"),
    /** Refresh a pending invitation's token + re-send the email. Stable error
     *  code: invite_email_failed. */
    resendInvite: (invitationId: string) =>
      request<{ ok: boolean }>(`/api/coach/invites/${invitationId}/resend`, {
        method: "POST",
        body: {},
      }),
  },
};
