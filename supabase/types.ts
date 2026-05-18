// Auto-derived from supabase/migrations — update when schema changes.
// Run `npx supabase gen types typescript --project-id <id>` to regenerate
// from live DB once SUPABASE_ACCESS_TOKEN is set.

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

// ── Enums ────────────────────────────────────────────────────────────────────

// Note: SQL enum is the source of truth. 'user' and 'client' are both legacy
// values that the 0021 migration backfills to 'customer'. They remain in the
// enum for back-compat but application code should treat them all as customer.
export type UserRole = "user" | "client" | "customer" | "coach" | "admin";
export type ClientStatus = "invited" | "active" | "paused";

export type SubscriptionPlan   = "legacy_free" | "free_trial" | "monthly" | "annual";
export type SubscriptionStatus = "trialing" | "active" | "past_due" | "cancelled" | "paused";
export type CoachConnectionStatus = "pending" | "active" | "removed";
export type AccountType = "depository" | "credit" | "loan" | "investment" | "other";
export type AccountSubtype =
  | "checking"
  | "savings"
  | "credit card"
  | "auto"
  | "mortgage"
  | "student"
  | "home equity"
  | "money market"
  | "cd"
  | "other";
export type GoalType = "savings" | "emergency_fund" | "sinking_fund" | "debt_payoff";
export type GoalStatus = "active" | "completed" | "paused";
export type DebtType =
  | "credit_card"
  | "student_loan"
  | "auto"
  | "mortgage"
  | "personal"
  | "medical"
  | "other";
export type PayoffStrategy = "avalanche" | "snowball";
export type PlaidItemStatus = "active" | "needs_reauth" | "disconnected";
export type CategoryRuleMatchType = "contains" | "startsWith" | "exact";
export type WebhookEventStatus = "received" | "processing" | "processed" | "failed" | "dead_letter";
export type SyncJobStatus = "pending" | "processing" | "completed" | "failed" | "dead_letter";
export type SyncJobTrigger = "webhook" | "reconciliation" | "manual" | "initial";
export type DataExportFormat = "json" | "csv";
export type DataExportStatus = "pending" | "processing" | "completed" | "failed" | "dead_letter";

// ── Row types ─────────────────────────────────────────────────────────────────

export type Profile = {
  id: string;
  full_name: string | null;
  role: UserRole;
  status: ClientStatus;
  household_size: number | null;
  monthly_income_cents: number | null;
  coaching_notes: string | null;
  invited_by: string | null;
  last_active_at: string | null;
  onboarding_step: number;
  onboarding_completed_at: string | null;
  deletion_requested_at: string | null;
  deletion_scheduled_at: string | null;
  /** Public-facing code for a coach/admin profile (e.g. "MIC-AB23C4"); null for customers. */
  coach_connection_code: string | null;
  /** 48-char hex token used for one-click unsubscribe links. Migration 0032. */
  unsubscribe_token: string | null;
  /** Channel preferences for non-transactional email (newsletter, product). */
  notification_prefs: Json;
  created_at: string;
  updated_at: string;
}

export type Invite = {
  id: string;
  email: string;
  token: string;
  invited_by: string | null;
  expires_at: string;
  redeemed_at: string | null;
  redeemed_by: string | null;
  created_at: string;
  first_name: string | null;
  last_name: string | null;
  household_size: number | null;
}

export type Account = {
  id: string;
  user_id: string;
  name: string;
  mask: string | null;
  type: AccountType;
  subtype: AccountSubtype;
  institution_name: string | null;
  institution_id: string | null;
  current_balance_cents: number;
  available_balance_cents: number | null;
  is_manual: boolean;
  plaid_account_id: string | null;
  plaid_item_id: string | null;
  balance_updated_at: string | null;
  created_at: string;
  updated_at: string;
}

export type Category = {
  id: string;
  user_id: string;
  name: string;
  parent_id: string | null;
  icon: string | null;
  color: string | null;
  is_income: boolean;
  is_archived: boolean;
  sort_order: number;
  created_at: string;
}

export type Transaction = {
  id: string;
  user_id: string;
  account_id: string;
  category_id: string | null;
  date: string;
  amount_cents: number;
  merchant_name: string | null;
  name: string;
  pending: boolean;
  notes: string | null;
  plaid_transaction_id: string | null;
  is_manual: boolean;
  created_at: string;
  updated_at: string;
}

export type Budget = {
  id: string;
  user_id: string;
  category_id: string;
  month: string;
  amount_cents: number;
  rollover: boolean;
  rollover_cents: number;
  created_at: string;
  updated_at: string;
}

export type Goal = {
  id: string;
  user_id: string;
  account_id: string | null;
  name: string;
  type: GoalType;
  target_amount_cents: number;
  current_amount_cents: number;
  target_date: string | null;
  status: GoalStatus;
  created_at: string;
  updated_at: string;
}

export type Debt = {
  id: string;
  user_id: string;
  account_id: string | null;
  name: string;
  type: DebtType;
  balance_cents: number;
  original_balance_cents: number;
  apr_basis_points: number;
  min_payment_cents: number;
  payoff_strategy: PayoffStrategy;
  created_at: string;
  updated_at: string;
}

export type NetWorthSnapshot = {
  id: string;
  user_id: string;
  month: string;
  net_worth_cents: number;
  assets_cents: number;
  debts_cents: number;
  created_at: string;
  updated_at: string;
}

export type CategoryRule = {
  id: string;
  user_id: string;
  pattern: string;
  match_type: CategoryRuleMatchType;
  category_id: string;
  created_at: string;
}

export type TransactionSplit = {
  id: string;
  transaction_id: string;
  user_id: string;
  category_id: string | null;
  amount_cents: number;
  note: string | null;
  created_at: string;
}

export type PlaidItem = {
  id: string;
  user_id: string;
  item_id: string;
  access_token_encrypted: string;
  institution_id: string | null;
  institution_name: string | null;
  cursor: string | null;
  status: PlaidItemStatus;
  last_synced_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
  requires_reauth_at: string | null;
  created_at: string;
  updated_at: string;
}

export type WebhookEvent = {
  id: string;
  source: string;
  payload_hash: string;
  webhook_type: string | null;
  webhook_code: string | null;
  item_id: string | null;
  raw_payload: Json;
  signature_header: string | null;
  status: WebhookEventStatus;
  attempts: number;
  last_attempt_at: string | null;
  last_error: string | null;
  received_at: string;
  processed_at: string | null;
}

export type TransactionsSyncJob = {
  id: string;
  plaid_item_id: string;
  user_id: string | null;
  trigger: SyncJobTrigger;
  webhook_event_id: string | null;
  status: SyncJobStatus;
  scheduled_at: string;
  started_at: string | null;
  completed_at: string | null;
  attempts: number;
  last_error: string | null;
  cursor_before: string | null;
  cursor_after: string | null;
  stats: Json | null;
  created_at: string;
  updated_at: string;
}

export type CoachConnection = {
  id:            string;
  customer_id:   string;
  coach_id:      string;
  status:        CoachConnectionStatus;
  invited_at:    string;
  accepted_at:   string | null;
  removed_at:    string | null;
  created_at:    string;
  updated_at:    string;
}

export type Subscription = {
  id:                     string;
  user_id:                string;
  stripe_customer_id:     string | null;
  stripe_subscription_id: string | null;
  plan:                   SubscriptionPlan;
  status:                 SubscriptionStatus;
  trial_ends_at:          string | null;
  current_period_ends_at: string | null;
  cancelled_at:           string | null;
  created_at:             string;
  updated_at:             string;
}

export type CoachAccessLog = {
  id:           string;
  coach_id:     string;
  customer_id:  string;
  action:       string;
  metadata:     Json | null;
  created_at:   string;
}

export type DataExport = {
  id: string;
  user_id: string;
  format: DataExportFormat;
  status: DataExportStatus;
  requested_at: string;
  started_at: string | null;
  completed_at: string | null;
  attempts: number;
  last_error: string | null;
  row_counts: Json | null;
  recipient_email: string | null;
  file_url: string | null;
  file_size_bytes: number | null;
}

export type FailedWebhook = {
  id: string;
  webhook_event_id: string | null;
  source: string;
  payload_hash: string | null;
  raw_payload: Json;
  attempts: number;
  last_error: string | null;
  failed_at: string;
  admin_notified: boolean;
  admin_notified_at: string | null;
}

export type AuditLog = {
  id: string;
  user_id: string | null;
  action: string;
  target_user_id: string | null;
  metadata: Json;
  resource_type: string | null;
  resource_id: string | null;
  ip_address: string | null;
  user_agent: string | null;
  success: boolean;
  created_at: string;
}

// ── Insert types (omit generated fields) ─────────────────────────────────────

export type ProfileInsert = Pick<Profile, "id"> & Partial<Omit<Profile, "id" | "created_at" | "updated_at">>;
export type AccountInsert = Omit<Account, "id" | "created_at" | "updated_at" | "plaid_account_id" | "plaid_item_id" | "institution_id" | "is_manual" | "balance_updated_at"> & { plaid_account_id?: string | null; plaid_item_id?: string | null; institution_id?: string | null; is_manual?: boolean; balance_updated_at?: string | null };
export type CategoryInsert = Omit<Category, "id" | "created_at" | "sort_order" | "is_archived" | "parent_id" | "is_income"> & { sort_order?: number; is_archived?: boolean; parent_id?: string | null; is_income?: boolean };
export type TransactionInsert = Omit<Transaction, "id" | "created_at" | "updated_at" | "category_id" | "merchant_name" | "notes" | "plaid_transaction_id" | "pending" | "is_manual"> & { category_id?: string | null; merchant_name?: string | null; notes?: string | null; plaid_transaction_id?: string | null; pending?: boolean; is_manual?: boolean };
export type BudgetInsert = Omit<Budget, "id" | "created_at" | "updated_at" | "rollover" | "rollover_cents"> & { rollover?: boolean; rollover_cents?: number };
export type GoalInsert = Omit<Goal, "id" | "created_at" | "updated_at">;
export type DebtInsert = Omit<Debt, "id" | "created_at" | "updated_at">;
export type NetWorthSnapshotInsert = Omit<NetWorthSnapshot, "id" | "created_at" | "updated_at">;
export type CategoryRuleInsert = Omit<CategoryRule, "id" | "created_at">;
export type TransactionSplitInsert = Omit<TransactionSplit, "id" | "created_at">;
export type PlaidItemInsert = Omit<PlaidItem, "id" | "created_at" | "updated_at">;
export type AuditLogInsert = Omit<AuditLog, "id" | "created_at" | "resource_type" | "resource_id" | "ip_address" | "user_agent" | "success" | "user_id" | "target_user_id" | "metadata"> & { user_id?: string | null; target_user_id?: string | null; metadata?: Json; resource_type?: string | null; resource_id?: string | null; ip_address?: string | null; user_agent?: string | null; success?: boolean };
export type InviteInsert = Omit<Invite, "id" | "created_at" | "redeemed_at" | "redeemed_by"> & { redeemed_at?: string | null; redeemed_by?: string | null };
export type DataExportInsert = Omit<DataExport, "id" | "requested_at" | "started_at" | "completed_at" | "attempts" | "last_error" | "row_counts" | "file_url" | "file_size_bytes" | "status"> & { status?: DataExportStatus; started_at?: string | null; completed_at?: string | null; attempts?: number; last_error?: string | null; row_counts?: Json | null; file_url?: string | null; file_size_bytes?: number | null };
export type CoachConnectionInsert = Omit<CoachConnection, "id" | "created_at" | "updated_at" | "invited_at" | "status" | "accepted_at" | "removed_at"> & { status?: CoachConnectionStatus; invited_at?: string; accepted_at?: string | null; removed_at?: string | null };
export type SubscriptionInsert    = Omit<Subscription, "id" | "created_at" | "updated_at" | "stripe_customer_id" | "stripe_subscription_id" | "trial_ends_at" | "current_period_ends_at" | "cancelled_at"> & { stripe_customer_id?: string | null; stripe_subscription_id?: string | null; trial_ends_at?: string | null; current_period_ends_at?: string | null; cancelled_at?: string | null };
export type CoachAccessLogInsert  = Omit<CoachAccessLog, "id" | "created_at" | "metadata"> & { metadata?: Json | null };
export type WebhookEventInsert = Omit<WebhookEvent, "id" | "received_at" | "status" | "attempts" | "last_attempt_at" | "last_error" | "processed_at"> & { status?: WebhookEventStatus; attempts?: number; last_attempt_at?: string | null; last_error?: string | null; processed_at?: string | null };
export type TransactionsSyncJobInsert = Omit<TransactionsSyncJob, "id" | "created_at" | "updated_at" | "scheduled_at" | "status" | "started_at" | "completed_at" | "attempts" | "last_error" | "cursor_before" | "cursor_after" | "stats"> & { scheduled_at?: string; status?: SyncJobStatus; started_at?: string | null; completed_at?: string | null; attempts?: number; last_error?: string | null; cursor_before?: string | null; cursor_after?: string | null; stats?: Json | null };
export type FailedWebhookInsert = Omit<FailedWebhook, "id" | "failed_at" | "admin_notified" | "admin_notified_at"> & { admin_notified?: boolean; admin_notified_at?: string | null };

// ── Update types (all optional except id) ────────────────────────────────────

export type AccountUpdate = Partial<Omit<Account, "id" | "user_id" | "created_at">>;
export type CategoryUpdate = Partial<Omit<Category, "id" | "user_id" | "created_at">>;
export type TransactionUpdate = Partial<Omit<Transaction, "id" | "user_id" | "created_at">>;
export type BudgetUpdate = Partial<Omit<Budget, "id" | "user_id" | "created_at">>;
export type GoalUpdate = Partial<Omit<Goal, "id" | "user_id" | "created_at">>;
export type DebtUpdate = Partial<Omit<Debt, "id" | "user_id" | "created_at">>;
export type PlaidItemUpdate = Partial<Omit<PlaidItem, "id" | "user_id" | "created_at">>;
export type ProfileUpdate = Partial<Omit<Profile, "id" | "created_at">>;
export type InviteUpdate = Partial<Omit<Invite, "id" | "created_at">>;

// ── In-app notifications + email tracking (migration 0032) ─────────────────

export type NotificationType =
  | "plaid_reauth_required"
  | "plaid_sync_failed"
  | "plaid_connected"
  | "unusual_activity"
  | "data_export_ready"
  | "account_deletion_scheduled"
  | "account_deletion_cancelled"
  | "coach_connected"
  | "coach_disconnected"
  | "subscription_payment_failed"
  | "subscription_trial_ending"
  | "system";

export type Notification = {
  id:           string;
  user_id:      string;
  type:         NotificationType;
  title:        string;
  body:         string | null;
  action_url:   string | null;
  metadata:     Json | null;
  read_at:      string | null;
  dismissed_at: string | null;
  created_at:   string;
};

export type NotificationInsert = {
  id?:           string;
  user_id:       string;
  type:          NotificationType;
  title:         string;
  body?:         string | null;
  action_url?:   string | null;
  metadata?:     Json | null;
  read_at?:      string | null;
  dismissed_at?: string | null;
  created_at?:   string;
};

export type NotificationUpdate = Partial<Pick<Notification, "read_at" | "dismissed_at">>;

export type EmailEvent = {
  id:          string;
  resend_id:   string | null;
  event_type:  string;
  recipient:   string;
  subject:     string | null;
  payload:     Json | null;
  occurred_at: string;
  received_at: string;
};

export type EmailEventInsert = Omit<EmailEvent, "id" | "received_at"> & {
  id?:          string;
  received_at?: string;
};

// ── Compound for Coaches (migration 0028) ───────────────────────────────────

export type CoachApplicationStatus = "pending" | "approved" | "rejected" | "withdrawn";
export type CoachSubscriptionPlan  = "starter" | "growth" | "pro";
export type ClientInvitationStatus = "pending" | "accepted" | "expired" | "revoked";

export type CoachProfile = {
  id:                    string;
  display_name:          string;
  bio:                   string | null;
  specialties:           string[];
  website:               string | null;
  connection_code:       string | null;
  application_status:    CoachApplicationStatus;
  application_data:      Json | null;
  approved_at:           string | null;
  approved_by:           string | null;
  rejected_at:           string | null;
  rejection_reason:      string | null;
  is_accepting_clients:  boolean;
  client_limit:          number;
  created_at:            string;
  updated_at:            string;
};

export type CoachProfileInsert = {
  id:                    string;
  display_name:          string;
  bio?:                  string | null;
  specialties?:          string[];
  website?:              string | null;
  connection_code?:      string | null;
  application_status?:   CoachApplicationStatus;
  application_data?:     Json | null;
  approved_at?:          string | null;
  approved_by?:          string | null;
  rejected_at?:          string | null;
  rejection_reason?:     string | null;
  is_accepting_clients?: boolean;
  client_limit?:         number;
};

export type CoachProfileUpdate = Partial<Omit<CoachProfile, "id" | "created_at">>;

export type CoachSubscription = {
  id:                          string;
  coach_id:                    string;
  stripe_customer_id:          string | null;
  stripe_subscription_id:      string | null;
  plan:                        CoachSubscriptionPlan;
  status:                      SubscriptionStatus;
  client_limit:                number;
  covers_client_subscriptions: boolean;
  trial_ends_at:               string | null;
  current_period_ends_at:      string | null;
  cancelled_at:                string | null;
  created_at:                  string;
  updated_at:                  string;
};

export type CoachSubscriptionInsert = Omit<CoachSubscription, "id" | "created_at" | "updated_at"> & {
  id?:         string;
  created_at?: string;
  updated_at?: string;
};

export type CoachSubscriptionUpdate = Partial<Omit<CoachSubscription, "id" | "coach_id" | "created_at">>;

export type SessionNote = {
  id:           string;
  coach_id:     string;
  client_id:    string;
  note:         string;             // ciphertext at rest
  session_date: string;
  created_at:   string;
  updated_at:   string;
};

export type SessionNoteInsert = Omit<SessionNote, "id" | "created_at" | "updated_at"> & {
  id?:         string;
  created_at?: string;
  updated_at?: string;
};

export type SessionNoteUpdate = Partial<Pick<SessionNote, "note" | "session_date">>;

export type ClientInvitation = {
  id:                   string;
  coach_id:             string;
  invited_email:        string;
  personal_message:     string | null;
  status:               ClientInvitationStatus;
  token:                string;
  expires_at:           string;
  accepted_at:          string | null;
  accepted_by_user_id:  string | null;
  created_at:           string;
};

export type ClientInvitationInsert = Omit<ClientInvitation, "id" | "created_at" | "accepted_at" | "accepted_by_user_id"> & {
  id?:                  string;
  created_at?:          string;
  accepted_at?:         string | null;
  accepted_by_user_id?: string | null;
};

export type ClientInvitationUpdate = Partial<Pick<ClientInvitation,
  "status" | "accepted_at" | "accepted_by_user_id" | "token" | "expires_at" | "personal_message"
>>;

// ── Cost monitoring & feature flags (migration 0027) ────────────────────────

export type FeatureFlag = {
  key:                  string;
  enabled:              boolean;
  description:          string | null;
  enabled_for_user_ids: string[];
  created_at:           string;
  updated_at:           string;
};

export type FeatureFlagInsert = {
  key:                  string;
  enabled?:             boolean;
  description?:         string | null;
  enabled_for_user_ids?: string[];
  created_at?:          string;
  updated_at?:          string;
};

export type FeatureFlagUpdate = Partial<Omit<FeatureFlag, "key" | "created_at">>;

export type PlaidOrphanedItem = {
  id:                  string;
  plaid_item_id:       string;
  user_id:             string;
  detected_at:         string;
  subscription_status: SubscriptionStatus | null;
  resolved_at:         string | null;
  resolution:          string | null;
};

export type PlaidOrphanedItemInsert = Omit<PlaidOrphanedItem, "id" | "detected_at"> & {
  id?:           string;
  detected_at?:  string;
};

export type CostAlertHistory = {
  id:           string;
  metric:       string;
  threshold:    number;
  observed:     number;
  period_month: string;
  fired_at:     string;
};

export type CostAlertHistoryInsert = Omit<CostAlertHistory, "id" | "fired_at"> & {
  id?:         string;
  fired_at?:   string;
};

export type EmailSendCounter = {
  period_month: string;
  count:        number;
  updated_at:   string;
};

// ── Database helper type (mirrors Supabase CLI output shape) ─────────────────
// Each table entry includes Relationships: [] as required by the Supabase
// client's GenericTable constraint.

type R = { Relationships: never[] };

export type Database = {
  public: {
    Views: Record<string, never>;
    Functions: {
      cash_flow_by_month: {
        Args: { p_start: string; p_end: string };
        Returns: { month: string; income: number; expense: number }[];
      };
      spending_by_category: {
        Args: { p_start: string; p_end: string };
        Returns: { category_id: string; category_name: string; total_cents: number }[];
      };
      claim_next_sync_job: {
        Args: Record<string, never>;
        Returns: TransactionsSyncJob | null;
      };
      mark_failed_webhook_notified: {
        Args: { p_id: string };
        Returns: void;
      };
      claim_next_data_export: {
        Args: Record<string, never>;
        Returns: DataExport | null;
      };
      bump_email_send_counter: {
        Args: { p_month: string; p_n?: number };
        Returns: void;
      };
      detect_plaid_orphans: {
        Args: Record<string, never>;
        Returns: { plaid_item_id: string; user_id: string; subscription_status: SubscriptionStatus }[];
      };
      users_over_item_threshold: {
        Args: { p_threshold?: number };
        Returns: { user_id: string; items_count: number }[];
      };
      db_size_bytes: {
        Args: Record<string, never>;
        Returns: number;
      };
      coach_active_client_count: {
        Args: { p_coach_id: string };
        Returns: number;
      };
      coach_has_active_subscription: {
        Args: { p_coach_id: string };
        Returns: boolean;
      };
      expire_stale_client_invitations: {
        Args: Record<string, never>;
        Returns: number;
      };
      upsert_notification: {
        Args: {
          p_user_id:    string;
          p_type:       NotificationType;
          p_title:      string;
          p_body?:      string | null;
          p_action_url?: string | null;
          p_metadata?:  Json | null;
        };
        Returns: string;
      };
    };
    Tables: {
      profiles: { Row: Profile; Insert: ProfileInsert; Update: ProfileUpdate } & R;
      invites: { Row: Invite; Insert: InviteInsert; Update: InviteUpdate } & R;
      accounts: { Row: Account; Insert: AccountInsert; Update: AccountUpdate } & R;
      categories: { Row: Category; Insert: CategoryInsert; Update: CategoryUpdate } & R;
      transactions: { Row: Transaction; Insert: TransactionInsert; Update: TransactionUpdate } & R;
      budgets: { Row: Budget; Insert: BudgetInsert; Update: BudgetUpdate } & R;
      goals: { Row: Goal; Insert: GoalInsert; Update: GoalUpdate } & R;
      debts: { Row: Debt; Insert: DebtInsert; Update: DebtUpdate } & R;
      net_worth_snapshots: {
        Row: NetWorthSnapshot;
        Insert: NetWorthSnapshotInsert;
        Update: Partial<Omit<NetWorthSnapshot, "id" | "user_id" | "created_at">>;
      } & R;
      category_rules: {
        Row: CategoryRule;
        Insert: CategoryRuleInsert;
        Update: Partial<Omit<CategoryRule, "id" | "user_id" | "created_at">>;
      } & R;
      transaction_splits: {
        Row: TransactionSplit;
        Insert: TransactionSplitInsert;
        Update: Partial<Omit<TransactionSplit, "id" | "created_at">>;
      } & R;
      plaid_items: { Row: PlaidItem; Insert: PlaidItemInsert; Update: PlaidItemUpdate } & R;
      audit_log: { Row: AuditLog; Insert: AuditLogInsert; Update: Record<string, never> } & R;
      webhook_events: {
        Row: WebhookEvent;
        Insert: WebhookEventInsert;
        Update: Partial<Omit<WebhookEvent, "id" | "received_at" | "raw_payload" | "payload_hash" | "source">>;
      } & R;
      transactions_sync_queue: {
        Row: TransactionsSyncJob;
        Insert: TransactionsSyncJobInsert;
        Update: Partial<Omit<TransactionsSyncJob, "id" | "created_at">>;
      } & R;
      failed_webhooks: {
        Row: FailedWebhook;
        Insert: FailedWebhookInsert;
        Update: Partial<Omit<FailedWebhook, "id" | "failed_at">>;
      } & R;
      data_exports: {
        Row: DataExport;
        Insert: DataExportInsert;
        Update: Partial<Omit<DataExport, "id" | "user_id" | "requested_at">>;
      } & R;
      health_check: {
        Row:    { id: number };
        Insert: { id: number };
        Update: { id?: number };
      } & R;
      coach_connections: {
        Row: CoachConnection;
        Insert: CoachConnectionInsert;
        Update: Partial<Omit<CoachConnection, "id" | "created_at" | "customer_id" | "coach_id">>;
      } & R;
      subscriptions: {
        Row: Subscription;
        Insert: SubscriptionInsert;
        Update: Partial<Omit<Subscription, "id" | "created_at" | "user_id">>;
      } & R;
      coach_access_log: {
        Row: CoachAccessLog;
        Insert: CoachAccessLogInsert;
        Update: Record<string, never>; // append-only
      } & R;
      feature_flags: {
        Row: FeatureFlag;
        Insert: FeatureFlagInsert;
        Update: FeatureFlagUpdate;
      } & R;
      plaid_orphaned_items: {
        Row: PlaidOrphanedItem;
        Insert: PlaidOrphanedItemInsert;
        Update: Partial<Omit<PlaidOrphanedItem, "id" | "plaid_item_id" | "user_id" | "detected_at">>;
      } & R;
      cost_alert_history: {
        Row: CostAlertHistory;
        Insert: CostAlertHistoryInsert;
        Update: Record<string, never>;
      } & R;
      email_send_counters: {
        Row: EmailSendCounter;
        Insert: Partial<EmailSendCounter> & { period_month: string };
        Update: Partial<Omit<EmailSendCounter, "period_month">>;
      } & R;
      coach_profiles: {
        Row: CoachProfile;
        Insert: CoachProfileInsert;
        Update: CoachProfileUpdate;
      } & R;
      coach_subscriptions: {
        Row: CoachSubscription;
        Insert: CoachSubscriptionInsert;
        Update: CoachSubscriptionUpdate;
      } & R;
      session_notes: {
        Row: SessionNote;
        Insert: SessionNoteInsert;
        Update: SessionNoteUpdate;
      } & R;
      client_invitations: {
        Row: ClientInvitation;
        Insert: ClientInvitationInsert;
        Update: ClientInvitationUpdate;
      } & R;
      notifications: {
        Row: Notification;
        Insert: NotificationInsert;
        Update: NotificationUpdate;
      } & R;
      email_events: {
        Row: EmailEvent;
        Insert: EmailEventInsert;
        Update: Record<string, never>;
      } & R;
    };
    Enums: {
      user_role: UserRole;
      client_status: ClientStatus;
      account_type: AccountType;
      account_subtype: AccountSubtype;
      goal_type: GoalType;
      goal_status: GoalStatus;
      debt_type: DebtType;
      payoff_strategy: PayoffStrategy;
      plaid_item_status: PlaidItemStatus;
      webhook_event_status: WebhookEventStatus;
      sync_job_status: SyncJobStatus;
      sync_job_trigger: SyncJobTrigger;
      data_export_format: DataExportFormat;
      data_export_status: DataExportStatus;
      subscription_plan:       SubscriptionPlan;
      subscription_status:     SubscriptionStatus;
      coach_connection_status:   CoachConnectionStatus;
      coach_application_status:  CoachApplicationStatus;
      coach_subscription_plan:   CoachSubscriptionPlan;
      client_invitation_status:  ClientInvitationStatus;
    };
  };
}
