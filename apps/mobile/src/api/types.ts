/**
 * Response shapes for the REST routes the mobile client consumes.
 *
 * These are hand-typed to match the server's `serialize()` helpers. When
 * the schemas/lib workspace extraction happens (separate refactor), these
 * become `import type { Account } from "@compound/schemas"`.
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
  features:     Record<string, boolean>;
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

export interface AccountsResponse {
  accounts: Account[];
}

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
  createdAt:    string;
}

export interface TransactionsResponse {
  transactions: Transaction[];
  nextCursor:   string | null;
}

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
