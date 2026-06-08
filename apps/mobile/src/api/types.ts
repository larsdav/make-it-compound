/**
 * Response shapes for the REST routes the mobile client consumes.
 *
 * The cross-client shapes (accounts, transactions, categories, budgets,
 * goals, debts, recurring, notifications, household) are RE-EXPORTED from
 * the shared zod schemas at `@shared/api/responses` — the single source of
 * truth the server routes also serialize through. We import the `z.infer`'d
 * TYPES via `import type`, which TypeScript erases at build time, so no zod
 * lands in the React Native bundle.
 *
 * If a server route changes its shape, update schemas/api/responses.ts and
 * both sides move in lockstep — drift becomes a typecheck error instead of a
 * silent runtime mismatch.
 *
 * Shapes that are mobile-only (BootResponse, VersionResponse,
 * TransactionFilters, NotificationPreferences, ProfileResponse,
 * PlaidLinkTokenResponse) stay defined locally below.
 */

import type {
  AccountResponse,
  AccountsResponse as SharedAccountsResponse,
  TransactionResponse,
  TransactionsResponse as SharedTransactionsResponse,
  CategoryResponse,
  WealthBuildingResponse as SharedWealthBuildingResponse,
  BudgetRowResponse,
  BudgetsResponse as SharedBudgetsResponse,
  GoalType as SharedGoalType,
  GoalProjectionResponse,
  GoalResponse,
  GoalsResponse as SharedGoalsResponse,
  GoalContributionResponse,
  GoalDetailResponse,
  DebtPayoffStrategy as SharedDebtPayoffStrategy,
  DebtResponse,
  DebtsResponse as SharedDebtsResponse,
  DebtPaymentResponse,
  DebtDetailResponse,
  RecurringMerchantResponse,
  RecurringResponse as SharedRecurringResponse,
  HouseholdMemberResponse,
  HouseholdResponse as SharedHouseholdResponse,
  MonthlyReportResponse as SharedMonthlyReportResponse,
  MonthlyReportListItem as SharedMonthlyReportListItem,
  MonthlyReportsListResponse as SharedMonthlyReportsListResponse,
  NetWorthMilestoneResponse as SharedNetWorthMilestoneResponse,
  CoachMessageResponse,
  CoachMessagesResponse as SharedCoachMessagesResponse,
  CoachMessageSendResponse as SharedCoachMessageSendResponse,
} from "@shared/api/responses";

// ── Mobile-only ───────────────────────────────────────────────────────────────

export interface BootResponse {
  user: { id: string; email: string };
  profile: {
    fullName:              string | null;
    avatarUrl:             string | null;
    onboardingCompletedAt: string | null;
    householdSize:         number | null;
    monthlyIncomeCents:    number | null;
  } | null;
  subscription: {
    plan:                 "free_trial" | "monthly" | "annual" | "legacy_free";
    status:               "trialing" | "active" | "past_due" | "cancelled" | "paused";
    trialEndsAt:          string | null;
    currentPeriodEndsAt:  string | null;
  } | null;
  gate:         "allow" | "redirect";
  gateReason:   string | null;
  gateRedirect: string | null;
  unreadCount:  number;
  server: { time: string };
}

export interface VersionResponse {
  minimum:         string;
  latest:          string;
  storeUrl:        string;
  blocked:         boolean;
  updateAvailable: boolean;
  message?:        string;
  maintenance?:    true;
}

// ── Accounts ────────────────────────────────────────────────────────────────

export type Account = AccountResponse;
export type AccountsResponse = SharedAccountsResponse;

// ── Transactions ────────────────────────────────────────────────────────────

export type Transaction = TransactionResponse;
export type TransactionsResponse = SharedTransactionsResponse;

export interface TransactionFilters {
  limit?:      number;
  cursor?:     string;
  from?:       string;
  to?:         string;
  accountId?:  string;
  categoryId?: string;
  q?:          string;
}

// ── Categories ──────────────────────────────────────────────────────────────

export type Category = CategoryResponse;

/** Wealth-building reporting tag on a category (orthogonal to `kind`). Mirrors
 *  the server's lib/categories/flow-role FLOW_ROLES. A category carrying any of
 *  these is an internal money-move, so the server forces kind='transfer'. */
export type FlowRole = "saving" | "investing" | "debt_paydown";

/** GET /api/wealth-building — saving + investing transfer rollup over a window. */
export type WealthBuildingResponse = SharedWealthBuildingResponse;

// ── Budgets ─────────────────────────────────────────────────────────────────

export type BudgetRow = BudgetRowResponse;
export type BudgetsResponse = SharedBudgetsResponse;

// ── Goals ───────────────────────────────────────────────────────────────────

export type GoalType = SharedGoalType;
export type GoalProjection = GoalProjectionResponse;
export type Goal = GoalResponse;
export type GoalsResponse = SharedGoalsResponse;
export type GoalContribution = GoalContributionResponse;
export type GoalDetail = GoalDetailResponse;

// ── Debts ───────────────────────────────────────────────────────────────────

export type DebtPayoffStrategy = SharedDebtPayoffStrategy;
export type Debt = DebtResponse;
export type DebtsResponse = SharedDebtsResponse;
export type DebtPayment = DebtPaymentResponse;
export type DebtDetail = DebtDetailResponse;

// ── Recurring / Subscriptions ──────────────────────────────────────────────

export type RecurringMerchant = RecurringMerchantResponse;
export type RecurringResponse = SharedRecurringResponse;

// ── Notifications ───────────────────────────────────────────────────────────

/**
 * Kept local + stricter than the shared schema (which types `type` as a
 * plain string, since the server emits many notification kinds). The mobile
 * UI only needs to recognise these; unknown kinds still render generically.
 */
export type NotificationType =
  | "plaid_reauth_required" | "plaid_sync_failed" | "plaid_connected"
  | "unusual_activity" | "data_export_ready"
  | "account_deletion_scheduled" | "account_deletion_cancelled"
  | "coach_connected" | "coach_disconnected"
  | "subscription_payment_failed" | "subscription_trial_ending" | "system";

export interface Notification {
  id:         string;
  type:       NotificationType;
  title:      string;
  body:       string | null;
  actionUrl:  string | null;
  metadata:   Record<string, unknown> | null;
  readAt:     string | null;
  dismissedAt:string | null;
  createdAt:  string;
}
export interface NotificationsResponse { notifications: Notification[] }

export interface NotificationPreferences {
  nudgesEnabled:             boolean;
  nudgeFrequency:            "weekly" | "biweekly" | "off";
  preferredDay:              string;
  emailWinsEnabled:          boolean;
  emailMonthlyReportEnabled: boolean;
}

// ── Profile / Household ────────────────────────────────────────────────────

export interface ProfileResponse {
  id:                     string;
  email:                  string;
  fullName:               string | null;
  role:                   "customer" | "coach" | "admin";
  householdSize:          number | null;
  monthlyIncomeCents:     number | null;
  // Pre-tax paycheck buckets (monthly cents) — fold into the real savings rate
  // + FI projection. See web lib/savings/pretax.ts. null = not provided.
  pretax401kCents:        number | null;
  pretaxMatchCents:       number | null;
  pretaxHsaCents:         number | null;
  grossIncomeCents:       number | null;
  avatarUrl:              string | null;
  coachConnectionCode:    string | null;
  onboardingCompletedAt:  string | null;
  createdAt:              string;
  updatedAt:              string;
}

export type HouseholdMember = HouseholdMemberResponse;
export type HouseholdResponse = SharedHouseholdResponse;

// ── Monthly reports ────────────────────────────────────────────────────────

export type MonthlyReport            = SharedMonthlyReportResponse;
export type MonthlyReportListItem    = SharedMonthlyReportListItem;
export type MonthlyReportsResponse   = SharedMonthlyReportsListResponse;
export type NetWorthMilestoneResponse = SharedNetWorthMilestoneResponse;

// ── Coach messages ────────────────────────────────────────────────────────────

export type CoachMessage             = CoachMessageResponse;
export type CoachMessagesResponse    = SharedCoachMessagesResponse;
export type CoachMessageSendResponse = SharedCoachMessageSendResponse;

// ── Plaid ──────────────────────────────────────────────────────────────────

export interface PlaidLinkTokenResponse {
  linkToken: string;
  expiration: string;
}
