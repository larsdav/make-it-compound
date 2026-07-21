/**
 * TanStack Query key factory. Keys mirror the REST resources in lib/api.ts —
 * always build keys through this object so invalidation prefixes line up.
 */

export const queryKeys = {
  boot: ["boot"] as const,
  dashboard: ["dashboard"] as const,
  profile: ["profile"] as const,
  accounts: ["accounts"] as const,
  /** Home-value (AVM) link state for one property account. */
  accountHomeValue: (id: string) => ["accounts", "home-value", id] as const,
  categories: ["categories"] as const,
  /** Active + archived — the settings/categories manager. */
  categoriesAll: ["categories", "all"] as const,
  categoryRules: ["category-rules"] as const,
  /** GET /api/settings/merchant-automap — "never auto-categorize" merchant list. */
  merchantAutomap: ["merchant-automap"] as const,
  /** GET /api/interest — the Interest Paid summary. */
  interest: ["interest"] as const,
  budget: {
    all: ["budget"] as const,
    month: (month: string) => ["budget", month] as const,
    /** GET /api/budget/targets — category sinking-fund targets. */
    targets: ["budget", "targets"] as const,
    /** GET /api/budget/bucket-transactions — drill-down for one bucket. */
    bucketTransactions: (bucketId: string) => ["budget", "bucket-transactions", bucketId] as const,
  },
  transactions: {
    all: ["transactions"] as const,
    list: (filters: Record<string, string | number | undefined>) =>
      ["transactions", "list", filters] as const,
    detail: (id: string) => ["transactions", "detail", id] as const,
    /** GET /api/transactions/transfer-pairs — suggested pairs awaiting review. */
    transferPairs: ["transactions", "transfer-pairs"] as const,
  },
  /** GET /api/receipts/inbox — capture-first receipts awaiting a
   *  user-confirmed transaction match (migration 0139). */
  receiptInbox: ["receipt-inbox"] as const,
  /** GET /api/hsa/vault — the HSA shoebox summary + claims (migration 0144,
   *  Compound Plus). Shared by the vault screen and the transaction-detail
   *  HSA tag section so one invalidation refreshes both. */
  hsaVault: ["hsa-vault"] as const,
  goals: {
    all: ["goals"] as const,
    detail: (id: string) => ["goals", id] as const,
  },
  debts: {
    all: ["debts"] as const,
    detail: (id: string) => ["debts", id] as const,
  },
  recurring: ["recurring"] as const,
  paySchedule: ["pay-schedule"] as const,
  bills: ["bills"] as const,
  forecast: ["forecast"] as const,
  sessions: ["sessions"] as const,
  /** supabase user_metadata.has_password — gates the current-password field. */
  hasPassword: ["auth", "has-password"] as const,
  recoveryCodes: ["recovery-codes"] as const,
  mfaFactors: ["mfa-factors"] as const,
  taxSummary: (year: number) => ["tax-summary", year] as const,
  weeklyInsight: ["insights", "weekly"] as const,
  weeklyWin: ["wins", "weekly"] as const,
  /** GET /api/progress — shared by HealthScoreCard's dashboard preview and
   *  the full Progress screen so one fetch warms both. */
  progress: ["progress"] as const,
  /** GET /api/getting-started — the post-onboarding setup checklist. */
  gettingStarted: ["getting-started"] as const,
  /** GET /api/roundup — the weekly round-up nudge. */
  roundup: ["roundup"] as const,
  wealthBuilding: ["wealth-building"] as const,
  spendingInsights: ["insights", "spending"] as const,
  netWorth: ["net-worth"] as const,
  netWorthHistory: ["net-worth", "history"] as const,
  netWorthMilestone: ["net-worth", "milestone"] as const,
  reports: {
    all: ["reports"] as const,
    month: (month: string) => ["reports", month] as const,
  },
  wrapped: {
    /** GET /api/wrapped — the year-in-review stats. */
    stats: ["wrapped", "stats"] as const,
    /** GET /api/wrapped/share — the active public share link (or null). */
    share: ["wrapped", "share"] as const,
  },
  notifications: {
    list: ["notifications"] as const,
    preferences: ["notifications", "preferences"] as const,
  },
  household: ["household"] as const,
  coach: {
    mine: ["coach", "mine"] as const,
    /** GET /api/coach/seats — sponsored-seat usage for the signed-in coach. */
    seats: ["coach", "seats"] as const,
    /** GET /api/coach/onboarding/progress — post-approval checklist. */
    onboarding: ["coach", "onboarding"] as const,
    /** GET /api/coach/invites — the coach's invitations (pending + recent). */
    invites: ["coach", "invites"] as const,
    /** GET /api/coach/referrals — coach-refers-coach share link + stats. */
    referrals: ["coach", "referrals"] as const,
    directory: (specialty?: string) => ["coach", "directory", specialty ?? "all"] as const,
    messages: ["coach", "messages"] as const,
    clientMessages: (clientId: string) => ["coach", "clients", clientId, "messages"] as const,
    clients: {
      all: ["coach", "clients"] as const,
      detail: (clientId: string) => ["coach", "clients", clientId, "detail"] as const,
      budget: (clientId: string, month: string) =>
        ["coach", "clients", clientId, "budget", month] as const,
      categories: (clientId: string) => ["coach", "clients", clientId, "categories"] as const,
      transactions: (clientId: string, filters: Record<string, string | number | undefined>) =>
        ["coach", "clients", clientId, "transactions", filters] as const,
      notes: (clientId: string) => ["coach", "clients", clientId, "notes"] as const,
      sessionBrief: (clientId: string) =>
        ["coach", "clients", clientId, "session-brief"] as const,
      actionItems: (clientId: string) =>
        ["coach", "clients", clientId, "action-items"] as const,
      goalProposals: (clientId: string) =>
        ["coach", "clients", clientId, "goal-proposals"] as const,
      cadence: (clientId: string) => ["coach", "clients", clientId, "cadence"] as const,
      assignments: (clientId: string) => ["coach", "clients", clientId, "assignments"] as const,
      /** GET /api/coach/clients/[clientId]/discussion-points — 🔖 prep flags. */
      discussionPoints: (clientId: string) =>
        ["coach", "clients", clientId, "discussion-points"] as const,
    },
  },
  // Client side of coach workflows
  myActionItems: ["action-items"] as const,
  myGoalProposals: ["goal-proposals"] as const,
  myAssignments: ["assignments"] as const,
  /** GET /api/invoices — coach-issued bills for the signed-in client. */
  myInvoices: ["invoices"] as const,
  // Budget methods (Gap 3)
  budgetMethod: {
    /** GET /api/budget-method — the useBudgetMethod() hook's source. */
    settings: ["budget-method"] as const,
    /** GET /api/onboarding/method — picker cards. */
    picker: ["budget-method", "picker"] as const,
    /** GET /api/budget-method/restorable — restore-offer data. */
    restorable: ["budget-method", "restorable"] as const,
    zeroBasedSummary: ["budget-method", "zero-based", "summary"] as const,
    zeroBasedSetupState: ["budget-method", "zero-based", "setup"] as const,
    fiftyThirtyTwentySummary: ["budget-method", "fifty-thirty-twenty", "summary"] as const,
    fiftyThirtyTwentySetupState: ["budget-method", "fifty-thirty-twenty", "setup"] as const,
    customSummary: ["budget-method", "custom", "summary"] as const,
    customSetupState: ["budget-method", "custom", "setup"] as const,
    payYourselfFirstSummary: ["budget-method", "pay-yourself-first", "summary"] as const,
    payYourselfFirstSetupState: ["budget-method", "pay-yourself-first", "setup"] as const,
    envelopeSummary: ["budget-method", "envelope", "summary"] as const,
    envelopeSetupState: ["budget-method", "envelope", "setup"] as const,
    detectedFixedBills: ["budget-method", "plan-ahead", "detected-bills"] as const,
    daytodayAverage: ["budget-method", "plan-ahead", "daytoday-average"] as const,
    planAheadSummary: ["budget-method", "plan-ahead", "summary"] as const,
    /** GET /api/settings/budget — the budget-targets editor (Gap 13). */
    targets: ["budget-method", "targets"] as const,
    /** GET /api/analytics/method-lens — analytics method lens card. */
    methodLens: ["budget-method", "method-lens"] as const,
    /** GET /api/method-links — ledger-category→bucket links (0098). */
    methodLinks: ["budget-method", "method-links"] as const,
  },
} as const;
