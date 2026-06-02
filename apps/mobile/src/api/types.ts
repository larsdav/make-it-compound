/**
 * Response shapes for the REST routes the mobile client consumes.
 * Hand-typed to match the server's serialize() helpers. Will become
 * imports from @compound/schemas once the workspace extraction lands.
 */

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

export interface Account {
  id:                    string;
  name:                  string;
  mask:                  string | null;
  type:                  string;
  subtype:               string | null;
  institutionName:       string | null;
  institutionId:         string | null;
  currentBalanceCents:   number;
  availableBalanceCents: number | null;
  balanceUpdatedAt:      string | null;
  plaidItemId:           string | null;
  isManual:              boolean;
  createdAt:             string;
}
export interface AccountsResponse { accounts: Account[] }

// ── Transactions ────────────────────────────────────────────────────────────

export interface Transaction {
  id:           string;
  date:         string;
  merchantName: string | null;
  name:         string;
  amountCents:  number;
  categoryId:   string | null;
  accountId:    string;
  notes:        string | null;
  pending:      boolean;
  logoUrl:      string | null;
  createdAt:    string;
}
export interface TransactionsResponse {
  transactions: Transaction[];
  nextCursor:   string | null;
}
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

export interface Category {
  id:         string;
  name:       string;
  icon:       string | null;
  isIncome:   boolean;
  kind:       string;
  taxLine:    string | null;
  archivedAt: string | null;
  createdAt:  string;
}

// ── Budgets ─────────────────────────────────────────────────────────────────

export interface BudgetRow {
  categoryId:    string;
  month:         string;
  amountCents:   number;
}
export interface BudgetsResponse {
  month:   string;
  budgets: BudgetRow[];
}

// ── Goals ───────────────────────────────────────────────────────────────────

export type GoalType = "savings" | "emergency_fund" | "sinking_fund" | "debt_payoff";

/** Pace/forecast projection the server computes per goal. */
export interface GoalProjection {
  monthsRemaining: number | null;
  requiredMonthly: number;   // cents/mo to finish on time
  recentMonthly:   number;   // cents/mo recent average
  onTrack:         boolean | null;
  forecastDate:    string | null;  // YYYY-MM-DD at recent pace
}

/**
 * Goal as returned by GET /api/goals (list). `currentAmount` is resolved
 * server-side — for account-linked goals it's the live balance delta from
 * the snapshot taken at link time; otherwise the contribution total.
 */
export interface Goal {
  id:              string;
  title:           string;
  type:            GoalType;
  emoji:           string | null;
  color:           string;
  targetAmount:    number;   // cents
  currentAmount:   number;   // cents
  targetDate:      string | null;
  isFamilyVisible: boolean;
  status:          "active" | "completed" | "paused";
  /** Linked account id, or null for a manually-contributed goal. */
  accountId:       string | null;
  percentComplete: number;   // 0-100, clamped
  projection:      GoalProjection;
}
export interface GoalsResponse { goals: Goal[] }

export interface GoalContribution {
  id:             string;
  amount_cents:   number;
  note:           string | null;
  contributed_at: string;
}

/** Goal as returned by GET /api/goals/[id] — adds the contribution ledger. */
export interface GoalDetail {
  id:              string;
  title:           string;
  type:            GoalType;
  emoji:           string | null;
  color:           string;
  targetAmount:    number;
  currentAmount:   number;
  targetDate:      string | null;
  isFamilyVisible: boolean;
  status:          "active" | "completed" | "paused";
  accountId:       string | null;
  contributions:   GoalContribution[];
}

// ── Debts ───────────────────────────────────────────────────────────────────

export type DebtPayoffStrategy = "avalanche" | "snowball";

/** Debt as returned by GET /api/debts (list). */
export interface Debt {
  id:                   string;
  name:                 string;
  type:                 string;
  balanceCents:         number;
  originalBalanceCents: number;
  aprBasisPoints:       number;          // basis points (5.5% = 550)
  minPaymentCents:      number;
  payoffStrategy:       DebtPayoffStrategy;
  /** Linked account id, or null for a manually-tracked debt. */
  accountId:            string | null;
  createdAt:            string;
}
export interface DebtsResponse { debts: Debt[] }

export interface DebtPayment {
  id:           string;
  amount_cents: number;
  note:         string | null;
  paid_at:      string;
}

/**
 * Debt as returned by GET /api/debts/[id]. Leaner than the list row — adds
 * the payment ledger but omits apr/min/strategy (only the list carries those).
 */
export interface DebtDetail {
  id:            string;
  name:          string;
  type:          string;
  balanceCents:  number;
  originalCents: number;
  accountId:     string | null;
  payments:      DebtPayment[];
}

// ── Recurring / Subscriptions ──────────────────────────────────────────────

export interface RecurringMerchant {
  key:              string;
  display:          string;
  monthlyCents:     number;
  frequencyMonths:  number;
  lastSeenDate:     string;
  typicalDay:       number;
  category:         string | null;
  logoUrl:          string | null;
  stale:            boolean;
  priceChange:      { fromCents: number; toCents: number; pctDelta: number } | null;
}
export interface RecurringResponse { merchants: RecurringMerchant[] }

// ── Notifications ───────────────────────────────────────────────────────────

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
  avatarUrl:              string | null;
  coachConnectionCode:    string | null;
  onboardingCompletedAt:  string | null;
  createdAt:              string;
  updatedAt:              string;
}

export interface HouseholdMember {
  userId:      string;
  email:       string;
  fullName:    string | null;
  isOwner:     boolean;
  joinedAt:    string;
}
export interface HouseholdResponse {
  householdId: string | null;
  members:     HouseholdMember[];
  pendingInvites: Array<{ email: string; sentAt: string }>;
}

// ── Plaid ──────────────────────────────────────────────────────────────────

export interface PlaidLinkTokenResponse {
  linkToken: string;
  expiration: string;
}
