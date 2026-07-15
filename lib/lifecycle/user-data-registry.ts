/**
 * User-data registry — the SINGLE SOURCE OF TRUTH for "where does a user's
 * data live, and how is it erased + exported."
 *
 * WHY THIS EXISTS: user data is spread across six D1 databases (which have NO
 * cross-DB cascade), R2, and external systems. Account deletion and the GDPR
 * self-serve export used to be two hand-maintained lists that drifted — a table
 * added to one but not the other either leaks past deletion (compliance breach)
 * or is silently missing from the export. Both `deleteUserD1Rows`
 * (lib/lifecycle/deletion.ts) and the export TABLES
 * (lib/lifecycle/data-export.ts) now derive from / are checked against THIS
 * list, and `__tests__/lib/lifecycle/user-data-registry.test.ts` scans the SQL
 * schema so a NEW user-keyed table in a non-core DB fails CI until it is
 * classified here.
 *
 * SCOPE — this registry is authoritative for EXPLICIT deletion, i.e. the
 * non-core databases (compound-ledger / -sessions / -notifs) where there is no
 * cascade. It deliberately does NOT enumerate compound-core tables: those are
 * erased by the `profiles` FK `ON DELETE CASCADE`, so a new core table is wiped
 * automatically (no leak risk). compound-audit is retained by design
 * (tamper-evident log); compound-cache is ephemeral.
 */

/** Non-core D1 databases that hold durable user data with no cross-DB cascade. */
export type ExplicitStore = "ledger" | "sessions" | "notifs";

/** All places user data lives (D1 + R2 + external systems). */
export type UserDataStore = ExplicitStore | "core" | "r2" | "external";

/** How account deletion erases this location. */
export type DeletionStrategy =
  | "core_cascade"  // erased by the profiles FK ON DELETE CASCADE (compound-core)
  | "explicit_d1"   // needs an explicit DELETE in deleteUserD1Rows (non-core DBs)
  | "step"          // erased by a dedicated deletion step (R2 objects / Resend / Plaid / auth)
  | "retained";     // intentionally NOT erased — `retainReason` says why

/**
 * The WHERE predicate for an `explicit_d1` delete. FIXED clauses only — never
 * free-form SQL — so the registry can never introduce an injection. Add a new
 * variant here if a table is keyed differently.
 */
export type UserKeyPredicate =
  | "user_id"             // WHERE user_id = ?
  | "coach_or_client"     // WHERE coach_id = ? OR client_id = ?
  | "coach_or_acceptedby"; // WHERE coach_id = ? OR accepted_by_user_id = ?

export interface UserDataLocation {
  store: UserDataStore;
  /** Table name (D1) or R2 prefix / external-system label. */
  name: string;
  deletion: DeletionStrategy;
  /** Required iff deletion === "explicit_d1". */
  predicate?: UserKeyPredicate;
  /** Whether this data appears in the GDPR self-serve export (data-export.ts). */
  exported: boolean;
  /** Required iff deletion === "retained". */
  retainReason?: string;
  note?: string;
}

export const USER_DATA_LOCATIONS: UserDataLocation[] = [
  // ── compound-ledger (separate DB, no cascade) ──────────────────────────────
  { store: "ledger", name: "transactions",               deletion: "explicit_d1", predicate: "user_id", exported: true },
  { store: "ledger", name: "transaction_monthly_summary", deletion: "explicit_d1", predicate: "user_id", exported: true },
  { store: "ledger", name: "transfer_pairs",             deletion: "explicit_d1", predicate: "user_id", exported: false, note: "transfer linkage — internal, not surfaced in the export" },
  { store: "ledger", name: "account_holdings",           deletion: "explicit_d1", predicate: "user_id", exported: false, note: "investment holdings snapshot — derived, not exported" },
  { store: "ledger", name: "recurring_streams",          deletion: "explicit_d1", predicate: "user_id", exported: true },
  // transactions_fts self-cleans via the transactions AFTER DELETE trigger (FTS shadow table).

  // ── compound-sessions (separate DB, no cascade). Coach↔client content — the
  //    deleted user may be EITHER side. Not in the export today (coach-private);
  //    flagged as a possible export gap for a CLIENT's own GDPR request. ───────
  { store: "sessions", name: "session_notes",         deletion: "explicit_d1", predicate: "coach_or_client",     exported: false, note: "coach-private encrypted notes; possible client-export gap" },
  { store: "sessions", name: "client_invitations",    deletion: "explicit_d1", predicate: "coach_or_acceptedby", exported: false },
  { store: "sessions", name: "coach_action_items",    deletion: "explicit_d1", predicate: "coach_or_client",     exported: false },
  { store: "sessions", name: "coach_messages",        deletion: "explicit_d1", predicate: "coach_or_client",     exported: false },
  { store: "sessions", name: "coach_goal_proposals",  deletion: "explicit_d1", predicate: "coach_or_client",     exported: false },
  { store: "sessions", name: "coach_meeting_cadences", deletion: "explicit_d1", predicate: "coach_or_client",    exported: false },
  { store: "sessions", name: "coach_assignments",      deletion: "explicit_d1", predicate: "coach_or_client",    exported: false, note: "coach→client assignments incl. the client's written responses (client_note)" },
  { store: "sessions", name: "coach_discussion_points", deletion: "explicit_d1", predicate: "coach_or_client",   exported: false, note: "coach-private session-prep flags (migration 0115); label/detail snapshot client data, so the CLIENT side of the wipe matters too" },

  // ── compound-notifs (separate DB, no cascade; cutover from core 2026-05-26) ─
  { store: "notifs", name: "notifications",      deletion: "explicit_d1", predicate: "user_id", exported: true, note: "can quote financial figures; exported from compound-notifs (NOT core — the table moved)" },
  { store: "notifs", name: "push_subscriptions", deletion: "explicit_d1", predicate: "user_id", exported: false, note: "Web Push endpoint + keys (PII); not exported, like active_sessions" },

  // ── R2 objects (no cascade) — erased by deleteUserR2Objects (a `delete-r2`
  //    workflow step). Transaction archives ARE folded into the export. ────────
  { store: "r2", name: "archives/transactions/<userId>/", deletion: "step", exported: true,  note: "cold transaction archive (>24mo); merged into the export via loadAllArchivedTransactions" },
  { store: "r2", name: "archives/session-notes/<coachId>/", deletion: "step", exported: false, note: "cold cancelled-coach session-notes archive (>90d, private bucket; AES-256-GCM ciphertext). Keyed on coach_id, so a self-deleting coach's own prefix is swept by deleteUserR2Objects. Known residue: a client's discussion content embedded in the coach-keyed NDJSON blob cannot be individually removed after archival (global DATA_ENCRYPTION_KEY, not per-user) — it is erased only when the coach's own account is deleted or the archive ages out." },
  { store: "r2", name: "exports/<userId>/",               deletion: "step", exported: false, note: "the generated export files themselves" },
  { store: "r2", name: "reports/<userId>/",               deletion: "step", exported: false, note: "monthly-report JSON/PDF" },
  { store: "r2", name: "receipts/<userId>/",              deletion: "step", exported: true, note: "receipt attachments + inbox (0137/0139, uploader-prefixed; metadata rows cascade off profiles in core). Metadata + full vision extraction are IN the export (transaction_attachments TableSpec, 2026-07-15); the binary files stay in-app-downloadable via GET /api/attachments/[id] — the export is a single JSON/CSV document, not an archive, and the user supplied the originals" },
  { store: "r2", name: "avatars/<key> (profiles + coach_profiles)", deletion: "step", exported: false, note: "avatar objects; keys captured off the profile rows before the D1 wipe" },
  { store: "r2", name: "coach-brand-logos/<coachId>-<ts>.webp (coach_profiles.brand_logo_r2_key)", deletion: "step", exported: false, note: "coach brand-logo object (public bucket); single key captured off coach_profiles before the D1 wipe, alongside the avatar keys" },

  // ── External systems — erased by their own deletion steps. ──────────────────
  { store: "external", name: "Resend marketing contact",   deletion: "step", exported: false, note: "removeMarketingContactForUser (remove-marketing step)" },
  { store: "external", name: "Plaid items",                deletion: "step", exported: false, note: "revokeAllUserPlaidItems (revoke-plaid step)" },
  { store: "external", name: "Supabase auth user",         deletion: "step", exported: false, note: "deleteAuthUserAndAudit (delete-auth step)" },

  // ── Retained by design (NOT erased on account deletion). ────────────────────
  { store: "external", name: "audit_log (compound-audit)", deletion: "retained", exported: false, retainReason: "tamper-evident hash-chained log; deletion is itself an audited event — see specs/data-lifecycle-and-retention.md" },
  { store: "external", name: "Paddle customer + transaction records", deletion: "retained", exported: false, retainReason: "Paddle is the merchant of record: customer, invoice/transaction, and tax records at the processor are retained for statutory tax/financial-audit periods and are NOT erasable on account deletion. The deletion flow cancels any live subscription (cancelBillingForUser) so no further billing occurs; processor-side erasure requests go to Paddle under its DPA/retention schedule.", note: "billing refs (billing_customer_ref / billing_subscription_ref) in D1 are erased by the core cascade" },
];

/** Entries that `deleteUserD1Rows` issues an explicit DELETE for (non-core DBs). */
export function explicitD1Deletions(): Array<UserDataLocation & { store: ExplicitStore; predicate: UserKeyPredicate }> {
  return USER_DATA_LOCATIONS.filter(
    (l): l is UserDataLocation & { store: ExplicitStore; predicate: UserKeyPredicate } =>
      l.deletion === "explicit_d1" && l.predicate !== undefined,
  );
}

/** Resolve a fixed (injection-safe) WHERE clause + bound params for a predicate. */
export function predicateClause(predicate: UserKeyPredicate, userId: string): { where: string; binds: string[] } {
  switch (predicate) {
    case "user_id":             return { where: "user_id = ?", binds: [userId] };
    case "coach_or_client":     return { where: "coach_id = ? OR client_id = ?", binds: [userId, userId] };
    case "coach_or_acceptedby": return { where: "coach_id = ? OR accepted_by_user_id = ?", binds: [userId, userId] };
  }
}
