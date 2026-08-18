/**
 * Plaid transaction-sync helpers — D1 edition.
 *
 *   • initialSync(item)         — first time we see this Item: /transactions/get
 *                                 last 24 months, upsert, then "" cursor for /sync.
 *   • incrementalSync(item)     — /transactions/sync with stored cursor.
 *   • refreshAccountBalances    — on-demand /accounts/balance/get → update D1.
 *
 * plaid_items + accounts live in `compound-core`.
 * transactions live in `compound-ledger`.
 */

import { getEnvAsync, waitUntil } from "@/lib/cf-context";
import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { createAdminClient } from "@/lib/auth/admin";
import {
  createPlaidClient,
  callPlaid,
  classifyPlaidError,
  type PlaidErrorInfo,
} from "@/lib/plaid";
import { decryptStoredPlaidAccessToken } from "@/lib/encryption";
import { categorizePlaidTransactions } from "@/lib/ai/categorize";
import { getHouseholdKey } from "@/lib/household";
import { lookupManyWithInlineFill } from "@/lib/merchants/intelligence";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import { isPaymentNetwork } from "@/lib/merchants/variable-spend";
import type { EnrichmentBlob } from "@/lib/plaid/enrichment-blob";
import { ensureSystemCategories } from "@/lib/categories/system";
import { detectSystemCategory, buildAccountTypeLookup } from "@/lib/categories/detect";
import { loadRulesForScope, matchRule, type CategoryRule } from "@/lib/categories/match-rule";
import { applyTransactionLinks, type PostedTxnForLink } from "@/lib/transaction-links";
import { resolvePfc, INCOME_CATEGORY_NAMES } from "@/lib/categories/pfc-mapping";
import { pairPlaidTaggedTransfers, runHeuristicPairingPass } from "@/lib/transfers/pairing";
import { checkBudgetThresholds } from "@/lib/budget/threshold-alerts";
import { invalidateRecurringCaches } from "@/lib/recurring";
import { logger } from "@/lib/log";
import { writeMetric } from "@/lib/analytics/metric";

const log = logger.child({ module: "plaid.sync" });
import type { SyncStats } from "@/schemas/domain/queue";

export interface PlaidTx {
  transaction_id: string;
  account_id: string;
  amount: number;
  iso_currency_code: string | null;
  date: string;
  /** Plaid's "authorized" date — when the user actually made the
   *  transaction, in the merchant's local TZ. We prefer this over
   *  `date` (the bank's posting date) for budget-month grouping so a
   *  Dec 31 11pm purchase doesn't land in January. May be null on rows
   *  that posted without a separate authorization step. */
  authorized_date?: string | null;
  name: string;
  merchant_name?: string | null;
  /** Plaid's stable entity id for the merchant, sent on the base
   *  /transactions/sync payload for most national merchants (free — same
   *  entity id space as the billed Enrich call's `entity_id`). */
  merchant_entity_id?: string | null;
  pending: boolean;
  /** Links a POSTED transaction back to the transaction_id its PENDING
   *  predecessor had — Plaid's own direct pending→posted signal. Present
   *  only on rows Plaid formed from a pending charge; absent otherwise.
   *  Used as the authoritative promotion match (below), ahead of the
   *  date+amount+merchant tuple heuristic — unlike the tuple, it isn't
   *  fooled by an amount/merchant drift between the pending and posted
   *  versions (e.g. a restaurant tip finalizing the charge). */
  pending_transaction_id?: string | null;
  category_id?: string | null;
  /** Plaid's own classification — passed to Workers AI as a hint. */
  personal_finance_category?: {
    primary?: string | null;
    detailed?: string | null;
    /** Plaid's confidence in its own classification (VERY_HIGH/HIGH/MEDIUM/
     *  LOW/UNKNOWN). Persisted (migration 0140) for the lazy budget-method
     *  bucket mapper — see lib/budget-methods/fifty-thirty-twenty/categorize.ts. */
    confidence_level?: string | null;
  } | null;
  /** Plaid's merchant logo URL when available. We persist it so the UI
   *  doesn't need a per-render network call. */
  logo_url?: string | null;
  /** Full timestamps (migration 0140) — `date`/`authorized_date` above stay
   *  the source of truth for budget-month grouping; these are additive. */
  datetime?: string | null;
  authorized_datetime?: string | null;
  /** 'in store' | 'online' | 'other' (migration 0140). */
  payment_channel?: string | null;
  /** Rides the base Transactions product — no separate Plaid billing
   *  (verified against the Plaid SDK types; see migration 0140's header). */
  location?: {
    address?: string | null;
    city?: string | null;
    region?: string | null;
    postal_code?: string | null;
    country?: string | null;
    lat?: number | null;
    lon?: number | null;
    store_number?: string | null;
  } | null;
  /** Multi-party breakdown (e.g. DoorDash the marketplace vs. Burger King the
   *  actual merchant) — display-only. lib/merchants/intelligence.ts's single
   *  counterparty (index 0, from the separate billed Enrich call) still owns
   *  rule-keying; this is purely additive for the transaction detail UI. */
  counterparties?: Array<{
    name?: string | null;
    type?: string | null;
    logo_url?: string | null;
    website?: string | null;
    entity_id?: string | null;
    confidence_level?: string | null;
  }> | null;
  website?: string | null;
  personal_finance_category_icon_url?: string | null;
  transaction_type?: string | null;
  transaction_code?: string | null;
}

/**
 * Everything from the raw Plaid transaction that's worth keeping but isn't
 * queried/filtered on — full counterparties[], the location fields nobody
 * aggregates by, the PFC icon, transaction_type/code, website. One JSON blob
 * (migration 0140) so a future Plaid enrichment field never needs its own
 * migration. Returns null when there's nothing to store (keeps rows from
 * accounts/items with no enrichment data free of an empty "{}" blob).
 */
export function buildEnrichmentData(t: PlaidTx): string | null {
  const data: EnrichmentBlob = {};
  if (t.location?.address)      data.address = t.location.address;
  if (t.location?.postal_code)  data.postalCode = t.location.postal_code;
  if (t.location?.store_number) data.storeNumber = t.location.store_number;
  if (t.counterparties && t.counterparties.length > 0) {
    data.counterparties = t.counterparties.map((c) => ({
      name:            c.name ?? null,
      type:            c.type ?? null,
      logoUrl:         c.logo_url ?? null,
      website:         c.website ?? null,
      entityId:        c.entity_id ?? null,
      confidenceLevel: c.confidence_level ?? null,
    }));
  }
  if (t.personal_finance_category_icon_url) data.pfcIconUrl = t.personal_finance_category_icon_url;
  if (t.transaction_type) data.transactionType = t.transaction_type;
  if (t.transaction_code) data.transactionCode = t.transaction_code;
  if (t.website)          data.website = t.website;
  return Object.keys(data).length > 0 ? JSON.stringify(data) : null;
}

/**
 * Entity ids carried FREE on the base /transactions/sync payload (2026-07-22)
 * — the no-cost complement to the billed Enrich call, mirroring its column
 * semantics so the two sources are interchangeable at the stamp site:
 *
 *   merchantEntityId     — Plaid's top-level `merchant_entity_id`, falling
 *                          back to a `type==='merchant'` counterparty's
 *                          entity id (the actual merchant on marketplace
 *                          rows: Burger King, not DoorDash).
 *   counterpartyEntityId — the `type==='merchant'` counterparty's entity id.
 *                          For ordinary merchants that's the merchant itself
 *                          (matching Enrich, whose counterparties[0] IS the
 *                          merchant); deliberately NULL when the payload only
 *                          names a payment app/marketplace — resolving a
 *                          pass-through's real recipient (Venmo → Daycare)
 *                          from the description is Enrich's unique job, and a
 *                          payment app's own entity id in this slot would
 *                          poison recipient-keyed rule matching.
 *
 * Consumed at every site that previously read only the Enrich cache: rule
 * matching, the AI flip-flop guard, the transactions INSERT, and
 * goal/debt transaction links. Enrich data still wins when present.
 */
export function payloadEntityIds(
  t: Pick<PlaidTx, "merchant_entity_id" | "counterparties">,
): { merchantEntityId: string | null; counterpartyEntityId: string | null } {
  const merchantCp = (t.counterparties ?? []).find(
    (c) => c.type === "merchant" && c.entity_id,
  );
  return {
    merchantEntityId:     t.merchant_entity_id ?? merchantCp?.entity_id ?? null,
    counterpartyEntityId: merchantCp?.entity_id ?? null,
  };
}

interface PlaidItemRow {
  id: string;
  user_id: string;
  item_id: string;
  access_token_encrypted: string;
  cursor: string | null;
  status: string;
}

interface PlaidAccountBalance {
  account_id: string;
  balances: { current: number | null; available: number | null };
}

/**
 * Resolve the Cloudflare bindings. Public functions accept an optional
 * `env` argument so the consumer worker (which has env passed in directly
 * and cannot use `getCloudflareContext`) can call them. When called from
 * the main worker, omit `env` and the OpenNext context is used.
 */
async function resolveEnv(override?: CompoundEnv): Promise<CompoundEnv> {
  return override ?? (await getEnvAsync());
}

async function loadItem(plaidItemId: string, envArg?: CompoundEnv): Promise<{ item: PlaidItemRow; accessToken: string } | null> {
  const env = await resolveEnv(envArg);
  const data = await env.DB_CORE
    .prepare(
      `SELECT id, user_id, item_id, access_token_encrypted, cursor, status
       FROM plaid_items WHERE item_id = ? LIMIT 1`,
    )
    .bind(plaidItemId)
    .first<PlaidItemRow>();
  if (!data) return null;

  const accessToken = decryptStoredPlaidAccessToken(data.access_token_encrypted);
  return { item: data, accessToken };
}

async function markNeedsReauth(plaidItemId: string, errorMessage: string, envArg?: CompoundEnv): Promise<void> {
  const env = await resolveEnv(envArg);
  const now = new Date().toISOString();
  await env.DB_CORE
    .prepare(
      `UPDATE plaid_items SET
         status             = 'needs_reauth',
         requires_reauth_at = ?,
         last_error_at      = ?,
         last_error         = ?,
         updated_at         = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE item_id = ? AND status != 'disconnected'`,
    )
    .bind(now, now, errorMessage, plaidItemId)
    .run();

  const item = await env.DB_CORE
    .prepare(
      "SELECT id, user_id, institution_name FROM plaid_items WHERE item_id = ? LIMIT 1",
    )
    .bind(plaidItemId)
    .first<{ id: string; user_id: string; institution_name: string | null }>();

  if (item?.user_id) {
    const { notify } = await import("@/lib/notifications");
    const institution = item.institution_name ?? "your bank";
    void notify({
      userId: item.user_id,
      type: "plaid_reauth_required",
      title: `${institution} needs a quick reconnect`,
      body: "Your bank revoked access — reconnect to resume syncing transactions.",
      actionUrl: "/app/accounts",
      metadata: { plaid_item_row_id: item.id, plaid_item_id: plaidItemId },
    }, env);

    // The in-app bell notification above is gated by inapp_plaid_enabled
    // inside notify(); the email has its own opt-out (email_reauth_enabled).
    const { getNotificationPrefs } = await import("@/lib/notification-prefs");
    const prefs = await getNotificationPrefs(env.DB_CORE, item.user_id);
    if (prefs.emailReauthEnabled) {
      const admin = createAdminClient();
      const { data: { user } } = await admin.auth.admin.getUserById(item.user_id);
      if (user?.email) {
        const { sendBankReauthRequiredEmail } = await import("@/lib/email");
        void sendBankReauthRequiredEmail({
          email: user.email,
          institutionName: institution,
          itemId: plaidItemId,
        }).catch((err) =>
          log.error("reauth_email_failed", { userId: item.user_id, plaidItemId, err }),
        );
      }
    }
  }
}

/**
 * Redelivery cost guard for Workers-AI categorization (2026-07-16).
 *
 * Plaid resends a row in `modified` liberally (pending→posted, merchant
 * refinement, amount finalization). The transactions INSERT's
 * `ON CONFLICT … category_id = COALESCE(transactions.category_id, excluded.category_id)`
 * never overwrites an already-set category — so re-running AI on a
 * redelivery of a row that already has a category produces a result that
 * gets silently discarded on write. `buildAlreadyCategorizedPlaidIds`
 * extracts which incoming ids that applies to from the existing-row lookup
 * already fetched for re-link dedup; `needsAiCategorization` is the gate
 * itself. Both are pure and exported so the decision is unit-testable
 * without standing up the full D1-backed upsertTransactions pipeline
 * (accounts, categories, system-category detection, merchant intelligence,
 * rules) — see __tests__/lib/plaid/upsert-ai-skip.test.ts.
 */
export function buildAlreadyCategorizedPlaidIds(
  existingRows: ReadonlyArray<{ plaid_transaction_id: string | null; category_id: string | null }>,
): Set<string> {
  const set = new Set<string>();
  for (const r of existingRows) {
    if (r.plaid_transaction_id && r.category_id !== null) set.add(r.plaid_transaction_id);
  }
  return set;
}

/**
 * True when this transaction still needs an AI pass. False for a
 * redelivery of an id that already has a persisted category (see
 * `buildAlreadyCategorizedPlaidIds`) — that AI result would be discarded by
 * the ON CONFLICT COALESCE. An id that exists but is still uncategorized
 * (category_id NULL) is NOT in that set, so this returns true for it — the
 * COALESCE is meant to backfill those rows, and a brand-new id (no existing
 * row at all) is likewise never in the set, so it also returns true.
 */
export function needsAiCategorization(
  plaidTransactionId: string,
  alreadyCategorizedPlaidIds: ReadonlySet<string>,
): boolean {
  return !alreadyCategorizedPlaidIds.has(plaidTransactionId);
}

/**
 * May a user's own rule override a SYSTEM-detected category? (2026-08-18)
 *
 * `detectSystemCategory` runs before the rule pass and its matches are removed
 * from it, so until this gate existed a user rule was never evaluated at all
 * for a row Plaid tagged TRANSFER_IN/TRANSFER_OUT: a "Fidelity → Investment
 * Transfer" rule was ignored whenever Plaid supplied the PFC and honoured
 * whenever it didn't, putting the same merchant in different categories
 * depending on invisible Plaid metadata (found in prod 2026-08-18).
 *
 * The detector's precedence is not arbitrary — it guarantees a detected
 * transfer lands on a `kind='transfer'` category and is therefore excluded
 * from spending aggregates. So the override is allowed ONLY when the rule's
 * target is ALSO `kind='transfer'`: the user may refine the generic "Account
 * transfer" into their own Savings/Investment Transfer (both transfers, so
 * every cash-flow aggregate behaves identically), while a rule pointing at a
 * spending category still loses. Letting that through would make real
 * transfers count as spending — the migration-0060 class of bug.
 *
 * Returns false for an unresolvable target (a rule naming a category the user
 * has since renamed/archived), so an unknown name can never silently strip a
 * transfer's exclusion. Pure + exported for unit testing without the full
 * D1-backed pipeline, mirroring the helpers above.
 */
export function canRuleOverrideSystemCategory(
  ruleTargetCategoryId: string | null | undefined,
  transferCategoryIds:  ReadonlySet<string>,
): boolean {
  if (!ruleTargetCategoryId) return false;
  return transferCategoryIds.has(ruleTargetCategoryId);
}

export type DedupDecision =
  | { action: "insert" }
  | { action: "skip" }
  | { action: "promote"; existingId: string };

/**
 * Pure re-link-dedup / pending-promotion decision for one incoming Plaid
 * transaction against the existing-row lookups upsertTransactions has
 * already built. Extracted (mirrors buildAlreadyCategorizedPlaidIds /
 * needsAiCategorization above) so this correctness-sensitive logic is
 * unit-testable without standing up the full D1-backed pipeline — see
 * __tests__/lib/plaid/dedup-decision.test.ts.
 *
 * Precedence, most specific first:
 *   1. exact (date|amount|merchant|plaid_transaction_id) match → insert
 *      (upsert path; ON CONFLICT handles it)
 *   2. this exact plaid_transaction_id already persisted (tuple drifted
 *      since we stored it) → insert (same upsert path)
 *   3. Plaid's own pending_transaction_id resolves to a row we still have
 *      marked pending → promote. Authoritative: not windowed by date, not
 *      fooled by an amount/merchant drift between pending and posted.
 *   4. a household sibling already holds this exact tuple → skip (joint
 *      account double-count guard; the row isn't ours to update)
 *   5. tuple match against our OWN existing rows: promote if that row is
 *      still pending, else it's a genuine re-link duplicate → skip
 *   6. no match at all → insert
 */
export function resolveTransactionDedup(
  t: {
    transaction_id: string; date: string; amount: number;
    merchant_name?: string | null; name: string; pending_transaction_id?: string | null;
  },
  existingKeys: ReadonlySet<string>,
  existingPlaidIds: ReadonlySet<string>,
  pendingRefMap: ReadonlyMap<string, { id: string; pending: number }>,
  householdSiblingKeys: ReadonlySet<string>,
  existingByTuple: ReadonlyMap<string, { id: string; plaid_transaction_id: string | null; pending: number }>,
): DedupDecision {
  const merchantLower = (t.merchant_name ?? t.name).toLowerCase();
  const amountCents = Math.round(t.amount * 100);
  const key      = `${t.date}|${amountCents}|${merchantLower}`;
  const exactKey = `${key}|${t.transaction_id}`;

  if (existingKeys.has(exactKey)) return { action: "insert" };
  if (existingPlaidIds.has(t.transaction_id)) return { action: "insert" };

  if (t.pending_transaction_id) {
    const ref = pendingRefMap.get(t.pending_transaction_id);
    if (ref && ref.pending === 1) return { action: "promote", existingId: ref.id };
  }

  if (householdSiblingKeys.has(key)) return { action: "skip" };

  const existing = existingByTuple.get(key);
  if (!existing) return { action: "insert" };
  return existing.pending === 1 ? { action: "promote", existingId: existing.id } : { action: "skip" };
}

async function upsertTransactions(userId: string, txs: PlaidTx[], envArg?: CompoundEnv): Promise<number> {
  if (txs.length === 0) return 0;
  const env = await resolveEnv(envArg);

  // Map Plaid's per-Item account_id → our accounts.id (compound-core).
  const plaidAccountIds = Array.from(new Set(txs.map((t) => t.account_id)));
  const ph = plaidAccountIds.map(() => "?").join(",");
  const accountsRes = await env.DB_CORE
    .prepare(
      `SELECT id, plaid_account_id, type FROM accounts
       WHERE user_id = ? AND plaid_account_id IN (${ph})`,
    )
    .bind(userId, ...plaidAccountIds)
    .all<{ id: string; plaid_account_id: string; type: string }>();
  const accountMap     = new Map((accountsRes.results ?? []).map((a) => [a.plaid_account_id, a.id]));
  const accountTypeMap = buildAccountTypeLookup(accountsRes.results ?? []);

  // Prefer Plaid's `authorized_date` (the day the user actually swiped
  // the card, in the merchant's local TZ) over `date` (the bank's posted
  // date, which can lag 1-3 days and lands in the wrong budget month for
  // late-night purchases). Falls back to `date` when authorized_date is
  // absent. Overriding it here means every downstream consumer — dedup
  // key, INSERT binding, embedding, R2 archive month bucket — uses the
  // same value, no drift between paths.
  const usable = txs
    .filter((t) => accountMap.has(t.account_id))
    .map((t) => ({ ...t, date: t.authorized_date || t.date }));
  if (usable.length === 0) return 0;

  // ── Re-link dedup + existing-row lookup ─────────────────────────────────────
  // Hoisted ABOVE categorization (2026-07-16) so the AI-categorization gate
  // below can see which incoming rows already have a persisted category —
  // see `alreadyCategorizedPlaidIds`. Was originally just above the dedup
  // filter; moving it earlier doesn't change its own semantics (still keyed
  // off `usable`'s dates, computed above) or the dedup filter's behavior —
  // only where its result becomes available.
  //
  // When a user removes a bank and re-links the SAME real-world bank, Plaid
  // assigns a new item_id AND fresh transaction_ids for the same historical
  // transactions. plaid_transaction_id (UNIQUE) would let them all through.
  // To stop that, fetch existing rows in the date range of the incoming batch
  // and build a key set of (date|amount_cents|merchant). Anything with a
  // matching key but a DIFFERENT plaid_transaction_id is a re-link duplicate
  // — skip the INSERT for those.
  const datesInBatch = usable.map((t) => t.date);
  const minDate = datesInBatch.reduce((a, b) => (a < b ? a : b));
  const maxDate = datesInBatch.reduce((a, b) => (a > b ? a : b));
  // Ledger seam — this whole function reads/writes the syncing user's ledger.
  const ledger = ledgerForUser(userId, env);
  const existingRes = await ledger
    .prepare(
      `SELECT id, plaid_transaction_id, date, amount_cents, pending, category_id,
              LOWER(IFNULL(merchant_name, name)) AS merchant_lower
       FROM transactions
       WHERE user_id = ? AND date >= ? AND date <= ?`,
    )
    .bind(userId, minDate, maxDate)
    .all<{ id: string; plaid_transaction_id: string | null; date: string; amount_cents: number; pending: number; category_id: string | null; merchant_lower: string }>();

  const existingKeys = new Set<string>();
  // Plaid ids already persisted in-window. Checked FIRST in the dedup filter:
  // a re-delivered transaction whose id we already hold must always take the
  // INSERT … ON CONFLICT upsert path, even when its tuple drifted (Plaid
  // moves `date` when authorized_date lands late, and fills merchant_name
  // once enrichment catches up on a fresh Item). Before this check, such a
  // row fell through to the tuple lookup and could tuple-match an UNRELATED
  // stale pending row — queueing a promotion that adopts an id another row
  // already holds → UNIQUE constraint failure that wedges the whole sync
  // batch (2026-07-08 re-link incident).
  const existingPlaidIds = new Set<string>();
  // Plaid ids already persisted with a category set — checked by the AI gate
  // below so a redelivery of an already-categorized row (Plaid resends
  // liberally: pending→posted, merchant refinement, amount finalization)
  // never burns a Workers AI call whose result the ON CONFLICT COALESCE
  // (below, "Once a category is set, NEVER overwrite it on resync") would
  // just discard. Rows with category_id IS NULL are deliberately NOT in this
  // set — the COALESCE is meant to backfill those, so they must still reach
  // AI. Caveat: this lookup is windowed by [minDate, maxDate] of the current
  // batch — a redelivered row whose date drifted outside that window on this
  // sync is treated as new and re-categorized. Rare and acceptable (the row
  // still lands correctly; it's just not free).
  // Built via the pure, separately-tested `buildAlreadyCategorizedPlaidIds`
  // helper above (needsAiCategorization is the corresponding gate).
  const alreadyCategorizedPlaidIds = buildAlreadyCategorizedPlaidIds(existingRes.results ?? []);
  for (const r of existingRes.results ?? []) {
    if (!r.plaid_transaction_id) continue;
    existingKeys.add(`${r.date}|${r.amount_cents}|${r.merchant_lower}|${r.plaid_transaction_id}`);
    existingPlaidIds.add(r.plaid_transaction_id);
  }
  // Tuple → existing row, for pending→posted promotion (see below).
  // When two existing rows collide on the same (date|amount|merchant) tuple
  // (e.g. an identical recurring charge that exists both pending AND posted),
  // PREFER the pending row. A naive last-write-wins could keep the posted row,
  // masking the pending→posted promotion below so the genuine pending row
  // stays stuck displaying "Pending" forever.
  type ExistingRow = { id: string; plaid_transaction_id: string | null; pending: number };
  const existingByTuple = new Map<string, ExistingRow>();
  for (const r of existingRes.results ?? []) {
    const tupleKey = `${r.date}|${r.amount_cents}|${r.merchant_lower}`;
    const prev = existingByTuple.get(tupleKey);
    if (prev && prev.pending === 1 && r.pending !== 1) continue; // keep the pending row
    existingByTuple.set(tupleKey, {
      id: r.id, plaid_transaction_id: r.plaid_transaction_id, pending: r.pending,
    });
  }

  // Direct pending→posted link (Plaid's `pending_transaction_id`) — resolved
  // via its OWN unwindowed query, not the [minDate, maxDate]-bounded
  // `existingRes` above. A pending charge can take days or weeks to post, so
  // its stored `date` may fall well outside this batch's window; the tuple
  // path (windowed) would simply miss it and insert a duplicate. Scoped to
  // `user_id = ?` like every other lookup here, so this can never resolve to
  // a household sibling's row.
  const pendingRefIds = Array.from(new Set(
    usable.map((t) => t.pending_transaction_id).filter((id): id is string => !!id),
  ));
  const pendingRefMap = new Map<string, { id: string; pending: number }>();
  if (pendingRefIds.length > 0) {
    const REF_CHUNK = 80; // D1 bound-parameter limit headroom
    for (let i = 0; i < pendingRefIds.length; i += REF_CHUNK) {
      const chunk = pendingRefIds.slice(i, i + REF_CHUNK);
      const ph = chunk.map(() => "?").join(",");
      const { results } = await ledger
        .prepare(
          `SELECT id, plaid_transaction_id, pending FROM transactions
           WHERE user_id = ? AND plaid_transaction_id IN (${ph})`,
        )
        .bind(userId, ...chunk)
        .all<{ id: string; plaid_transaction_id: string; pending: number }>();
      for (const r of results ?? []) pendingRefMap.set(r.plaid_transaction_id, { id: r.id, pending: r.pending });
    }
  }

  // ── User's categories: needed for both AI prompt + name→id mapping ─────────
  // Active only — new transactions must never be assigned into an archived
  // (retired) category.
  const { results: catRows } = await env.DB_CORE
    .prepare("SELECT id, name, kind FROM categories WHERE user_id = ? AND is_archived = 0")
    .bind(userId)
    .all<{ id: string; name: string; kind: string }>();
  const categoryIdByName = new Map((catRows ?? []).map((c) => [c.name, c.id]));
  const validCategoryNames = Array.from(categoryIdByName.keys());
  // Transfer-category ids — gates the system-hit rule override below, which
  // must never move a detected transfer onto a spending category.
  const transferCategoryIds = new Set(
    (catRows ?? []).filter((c) => c.kind === "transfer").map((c) => c.id),
  );

  // ── System-category detection (interest charges + intra-account transfers) ─
  // Runs FIRST so AI never overrides an interest charge with a generic
  // "Bank Fees" label, and so credit-card-payment transfers don't burn an
  // AI call only to be excluded from spending later.
  const systemIds = await ensureSystemCategories(userId, env);
  const systemHits = new Map<string, string>(); // plaid_tx_id → category_id
  const afterSystem: typeof usable = [];
  for (const t of usable) {
    const matchedCategoryId = detectSystemCategory(
      {
        plaid_transaction_id: t.transaction_id,
        account_id:           t.account_id,
        merchant_name:        t.merchant_name ?? t.name,
        raw_name:             t.name,
        plaid_pfc_primary:    t.personal_finance_category?.primary ?? null,
        plaid_pfc_detailed:   t.personal_finance_category?.detailed ?? null,
      },
      accountTypeMap.get(t.account_id),
      systemIds,
    );
    if (matchedCategoryId) {
      systemHits.set(t.transaction_id, matchedCategoryId);
    } else {
      afterSystem.push(t);
    }
  }

  // ── merchant_intelligence cache lookup + bounded inline-fill ───────────────
  // Pulled BEFORE rule matching so the rule lookup can use Plaid Enrich
  // entity_ids when available. Cache misses are filled inline (up to a
  // per-sync cap) so this sync's later steps — round-2 system detection,
  // PFC fallback, entity-keyed rules — get Enrich data on the FIRST
  // sighting instead of waiting up to 24h for the drain cron.
  //
  // Bounded at 50 Enrich calls per sync = $0.10 worst case. Misses beyond
  // the cap still get a placeholder so the drain cron handles the tail.
  const merchantDescsForIntel = afterSystem.map((t) => t.merchant_name ?? t.name);
  // Per-description amount + date hints so Enrich gets the actual
  // direction/date instead of a sentinel — fewer mis-classified incomes.
  const amountByDesc = new Map<string, number>();
  const dateByDesc   = new Map<string, string>();
  // Descriptions whose sync payload already carried an entity id AND a PFC
  // (2026-07-22): a billed Enrich call would only re-derive what the free
  // payload just told us, so these skip the inline fill AND the drain-cron
  // placeholder entirely. Payment networks (Venmo/Zelle/…) are never skipped
  // — resolving the pass-through's real recipient from the description is
  // Enrich's unique job. Enrich also keeps: no-PFC banks, garbage
  // descriptors, and manual/CSV rows (which never see a Plaid payload).
  const payloadRichDescs = new Set<string>();
  for (const t of afterSystem) {
    const desc = t.merchant_name ?? t.name;
    if (!amountByDesc.has(desc)) amountByDesc.set(desc, Math.round(t.amount * 100));
    const prevDate = dateByDesc.get(desc);
    if (!prevDate || t.date > prevDate) dateByDesc.set(desc, t.date);
    if (
      !payloadRichDescs.has(desc) &&
      payloadEntityIds(t).merchantEntityId &&
      t.personal_finance_category?.primary &&
      !isPaymentNetwork(normalizeMerchant(desc))
    ) {
      payloadRichDescs.add(desc);
    }
  }
  const intelligence = await lookupManyWithInlineFill(merchantDescsForIntel, env, {
    maxInlineCalls: 50,
    context: { amountByDesc, dateByDesc },
    skipFill: payloadRichDescs,
  }).catch(() => new Map<string, Awaited<ReturnType<typeof lookupManyWithInlineFill>> extends Map<string, infer V> ? V : never>());

  // ── System-category detection: round 2 using Enrich's PFC ──────────────────
  // Some banks (smaller credit unions, a few neobanks) don't populate
  // `personal_finance_category` on raw transactions — round 1 missed them.
  // Plaid Enrich fills the gap with its own PFC. Re-run the system
  // detector for any row where Enrich provided a categoryHint the raw
  // transaction didn't have. Catches CC payments + intra-account
  // transfers on no-PFC items so the budget exclusion fires at sync time
  // instead of waiting for the heuristic pairing pass.
  const afterSystemRound2: typeof afterSystem = [];
  for (const t of afterSystem) {
    const intel = intelligence.get(t.merchant_name ?? t.name);
    const rawPrimary  = t.personal_finance_category?.primary  ?? null;
    const rawDetailed = t.personal_finance_category?.detailed ?? null;
    const enrichPrimary  = intel?.categoryHint       ?? null;
    const enrichDetailed = intel?.categoryHintDetail ?? null;
    // Only worth re-running when Enrich gives us a signal the raw txn lacked.
    if (!enrichPrimary || (rawPrimary && rawPrimary === enrichPrimary)) {
      afterSystemRound2.push(t);
      continue;
    }
    const matchedCategoryId = detectSystemCategory(
      {
        plaid_transaction_id: t.transaction_id,
        account_id:           t.account_id,
        merchant_name:        t.merchant_name ?? t.name,
        raw_name:             t.name,
        plaid_pfc_primary:    enrichPrimary  ?? rawPrimary,
        plaid_pfc_detailed:   enrichDetailed ?? rawDetailed,
      },
      accountTypeMap.get(t.account_id),
      systemIds,
    );
    if (matchedCategoryId) {
      systemHits.set(t.transaction_id, matchedCategoryId);
    } else {
      afterSystemRound2.push(t);
    }
  }

  // ── Rule-based pre-categorization ──────────────────────────────────────────
  // Shared with /app/transactions' "Apply rules" — single source of truth
  // in lib/categories/match-rule.ts. Now ENTITY-keyed: when Enrich has
  // classified a merchant, the rule matches on Plaid's stable entity id
  // and the merchant-name normalization stack only acts as a fallback.
  const { householdId } = await getHouseholdKey(userId, env);
  const rules = await loadRulesForScope(env.DB_CORE, userId, householdId);

  // `source` distinguishes how this categorization was reached so the UI
  // can render "you set this" vs "rule matched" vs "Plaid suggests" vs
  // "AI guess" without overloading confidence.
  type CategorySource = "rule" | "pfc" | "ai";
  interface Categorization {
    category:     string | null;
    merchantName: string;
    confidence:   "high" | "medium" | "low";
    source:       CategorySource;
  }
  const ruleHits = new Map<string, Categorization>();
  const pfcHits  = new Map<string, Categorization>();
  const needsAI:  typeof afterSystemRound2 = [];
  for (const t of afterSystemRound2) {
    const merchant = t.merchant_name ?? t.name;
    const intel = intelligence.get(merchant);
    // Entity ids: Enrich first (resolves pass-through recipients the payload
    // can't), the free sync-payload ids as fallback — so entity-keyed rules
    // match on the FIRST sighting of a merchant, before Enrich has run.
    const payloadIds = payloadEntityIds(t);
    const entityId             = intel?.entityId             ?? payloadIds.merchantEntityId;
    const counterpartyEntityId = intel?.counterpartyEntityId ?? payloadIds.counterpartyEntityId;

    // Pass 1-4: shared matchRule. Entity-keyed passes (1-2) win when
    // an entity_id is known; pattern-keyed passes (3-4) cover
    // merchants with no entity id from either source.
    const hit = matchRule(
      {
        rawMerchant:           merchant,
        amountCents:           Math.round(t.amount * 100),
        entityId,
        counterpartyEntityId,
      },
      rules,
    );
    if (hit) {
      ruleHits.set(t.transaction_id, {
        category:     hit.categoryName,
        merchantName: intel?.cleanMerchantName ?? merchant,
        confidence:   "high",
        source:       "rule",
      });
      continue;
    }

    // Pass 5: PFC mapping. Prefer Enrich's PFC (richer signal); fall
    // back to the transaction's own PFC when no Enrich data exists.
    // Plaid's classifier beats a general 3B LLM on the common cases —
    // resolve it before invoking AI to cut ~70-80% of model calls and
    // remove a class of flip-flop bugs.
    const pfc = resolvePfc(
      intel?.categoryHint        ?? t.personal_finance_category?.primary  ?? null,
      intel?.categoryHintDetail  ?? t.personal_finance_category?.detailed ?? null,
      categoryIdByName,
      Math.round(t.amount * 100),
    );
    if (pfc) {
      pfcHits.set(t.transaction_id, {
        category:     pfc.categoryName,
        merchantName: intel?.cleanMerchantName ?? merchant,
        // 'medium' — surfaces the "✓ Make this a rule" pill so the user
        // can promote a PFC-derived guess into a durable entity-keyed
        // rule with one tap. 'high' would silently lock it in.
        confidence:   "medium",
        source:       "pfc",
      });
      continue;
    }

    // AI ONLY when we have neither a rule nor a PFC mapping — and only
    // when no source has classified this merchant to an entity. If the
    // entity is known (Enrich or the sync payload) but we matched nothing,
    // the user genuinely needs to write a rule; an AI guess would just
    // flip-flop on the next sync.
    if (entityId) continue;
    // Redelivery cost guard (see needsAiCategorization above): this exact
    // plaid_transaction_id already has a category persisted, so the
    // INSERT's ON CONFLICT COALESCE (below) will discard whatever the model
    // returns — don't pay for the call.
    if (!needsAiCategorization(t.transaction_id, alreadyCategorizedPlaidIds)) continue;
    needsAI.push(t);
  }

  // ── User-rule refinement of system-detected transfers ──────────────────────
  // The system detector runs before the rule pass and its matches are removed
  // from it (`afterSystem`/`afterSystemRound2`), so until 2026-08-18 a user's
  // OWN rule was never even evaluated for a row Plaid tagged TRANSFER_IN/OUT.
  // A "Fidelity → Investment Transfer" rule was therefore silently ignored
  // whenever Plaid supplied the PFC, and honoured whenever it didn't — the same
  // merchant landing in a different category depending on invisible Plaid
  // metadata (the inconsistency found in prod 2026-08-18).
  //
  // The detector's precedence exists for a real reason: it guarantees a
  // transfer gets a `kind='transfer'` category so it's excluded from spending.
  // So this override is GATED on the rule's target ALSO being kind='transfer' —
  // the user may refine the generic "Account transfer" into their own
  // Savings/Investment Transfer, but a rule pointing at a spending category
  // still loses, preserving the cash-flow invariant (the migration-0060 class
  // of bug). See specs/transactions-and-categorization.md.
  //
  // These rows deliberately skipped the Enrich lookup + AI pass above (cost),
  // so entity ids come from the raw payload only; pattern passes still apply.
  for (const t of usable) {
    if (!systemHits.has(t.transaction_id)) continue;
    const merchant = t.merchant_name ?? t.name;
    const payloadIds = payloadEntityIds(t);
    const hit = matchRule(
      {
        rawMerchant:           merchant,
        amountCents:           Math.round(t.amount * 100),
        entityId:              payloadIds.merchantEntityId,
        counterpartyEntityId:  payloadIds.counterpartyEntityId,
      },
      rules,
    );
    if (!hit) continue;
    // Unknown or non-transfer target → keep the detector's classification.
    const targetId = categoryIdByName.get(hit.categoryName);
    if (!canRuleOverrideSystemCategory(targetId, transferCategoryIds)) continue;
    // Hand the row to the normal rule path: dropping it from systemHits makes
    // the INSERT below resolve it through `categorized` (so category_source
    // becomes 'rule', not 'system') and gives the Vectorize embedding the
    // refined category instead of the "Other" fallback.
    systemHits.delete(t.transaction_id);
    ruleHits.set(t.transaction_id, {
      category:     hit.categoryName,
      merchantName: intelligence.get(merchant)?.cleanMerchantName ?? merchant,
      confidence:   "high",
      source:       "rule",
    });
  }

  // ── AI categorization (Workers AI) for the rump unmatched set ──────────────
  // Few-shot examples are the feedback loop — every user correction
  // becomes a rule, which then becomes a hint the model sees on the next
  // sync. Sort by (specificity, recency): amount-bound + longer patterns
  // rank highest; ties broken by newest createdAt. Cap at 5 — the prompt
  // budget is tight on the 8B-fast model and bigger blocks didn't
  // measurably improve accuracy in ad-hoc benchmarks.
  const fewShotExamples = rules
    .filter((r: CategoryRule) => r.pattern.length >= 4)
    .slice()
    .sort((a: CategoryRule, b: CategoryRule) => {
      const aSpec = (a.amountCents !== null ? 10 : 0) + a.pattern.length;
      const bSpec = (b.amountCents !== null ? 10 : 0) + b.pattern.length;
      if (bSpec !== aSpec) return bSpec - aSpec;
      const aAt = a.createdAt ?? "";
      const bAt = b.createdAt ?? "";
      return bAt.localeCompare(aAt);
    })
    .slice(0, 5)
    .map((r: CategoryRule) => ({
      merchant: r.amountCents !== null
        ? `${r.pattern} (at $${(r.amountCents / 100).toFixed(2)})`
        : r.pattern,
      category: r.categoryName,
    }));

  // Fail-soft: rows the model can't categorize keep category=null and we
  // leave category_id NULL on the INSERT (uncategorized in the UI) — better
  // than dumping everything into a phantom "Other" bucket.
  // AI opt-out (Privacy Policy §9): rules + PFC passes above still apply;
  // only the model pass is skipped (rows land uncategorized for manual review).
  const { isAiOptedOut } = await import("@/lib/ai/opt-out");
  const aiRaw = (needsAI.length === 0 || validCategoryNames.length === 0 || await isAiOptedOut(userId, env))
    ? new Map<string, { category: string | null; merchantName: string; confidence: "high" | "medium" | "low" }>()
    : await categorizePlaidTransactions(
        // Recent-first so the per-sync AI cap (lib/ai/categorize.ts) keeps the
        // newest transactions when a 24-month backlog exceeds the ceiling —
        // year-old rows are left uncategorized rather than newly-synced ones.
        needsAI
          .slice()
          .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))
          .map((t) => ({
            plaid_transaction_id: t.transaction_id,
            merchant_name:        t.merchant_name ?? t.name,
            amount:               t.amount,
            plaid_category_hint:  t.personal_finance_category?.primary ?? undefined,
          })),
        validCategoryNames,
        env,
        fewShotExamples,
      ).catch(() => new Map<string, { category: string | null; merchantName: string; confidence: "high" | "medium" | "low" }>());
  // Sign guard: if AI assigned an income category to an outflow (positive
  // amount_cents in Plaid convention = expense), clear the category so the
  // row lands in Uncategorized rather than inflating income. This catches
  // mis-classifications like "ANNUAL MEMBERSHIP FEE" → "Other Income".
  const aiCategorized = new Map<string, Categorization>();
  const needsAIByTxId = new Map(needsAI.map((t) => [t.transaction_id, t]));
  for (const [k, v] of aiRaw) {
    if (v.category && INCOME_CATEGORY_NAMES.has(v.category)) {
      const tx = needsAIByTxId.get(k);
      if (tx && tx.amount > 0) {
        // Outflow tagged as income by AI — drop the category.
        aiCategorized.set(k, { ...v, category: null, source: "ai" });
        continue;
      }
    }
    aiCategorized.set(k, { ...v, source: "ai" });
  }

  // Unified lookup. Precedence (most specific first): rule > PFC > AI.
  // Apply in reverse-precedence so later writes overwrite earlier:
  //   start with AI, layer PFC on top, then rules win all ties.
  const categorized = new Map<string, Categorization>(aiCategorized);
  for (const [k, v] of pfcHits)  categorized.set(k, v);
  for (const [k, v] of ruleHits) categorized.set(k, v);

  // Categorization breakdown metrics — one data point per source type per
  // upsert call. Logged before the batch INSERT while all counts are final.
  writeMetric(env, "plaid.categorize.system", { value: systemHits.size });
  writeMetric(env, "plaid.categorize.rule",   { value: ruleHits.size });
  writeMetric(env, "plaid.categorize.pfc",    { value: pfcHits.size });
  writeMetric(env, "plaid.categorize.ai",     { value: aiCategorized.size });
  writeMetric(env, "plaid.categorize.total",  { value: usable.length });
  if (aiCategorized.size > 0) {
    const { track } = await import("@/lib/analytics/track");
    track(env, "transaction_categorized_ai", { userId, value: aiCategorized.size });
  }

  // ── Household joint-account dedup ──────────────────────────────────────────
  // When two household members each link the same joint checking account
  // via their own Plaid Items, the same $1500 rent payment ends up
  // inserted twice — once per member — and the household budget reads
  // $3000. Detect this by finding sibling accounts in the household with
  // matching (institution_id, mask), then check for matching
  // (date, amount, merchant) tuples on those sibling rows. Skipped
  // entirely for solo users (no household siblings) so the perf cost is
  // zero in the common case.
  const householdSiblingKeys = new Set<string>();
  try {
    const profile = await env.DB_CORE
      .prepare("SELECT household_id FROM profiles WHERE id = ? LIMIT 1")
      .bind(userId)
      .first<{ household_id: string | null }>();
    if (profile?.household_id) {
      const { results: otherMembers } = await env.DB_CORE
        .prepare(
          "SELECT id FROM profiles WHERE household_id = ? AND id != ?",
        )
        .bind(profile.household_id, userId)
        .all<{ id: string }>();
      const otherIds = (otherMembers ?? []).map((m) => m.id);
      if (otherIds.length > 0) {
        // My account fingerprints (institution_id|mask).
        const myAccts = await env.DB_CORE
          .prepare(
            `SELECT institution_id, mask FROM accounts
             WHERE user_id = ? AND mask IS NOT NULL AND institution_id IS NOT NULL`,
          )
          .bind(userId)
          .all<{ institution_id: string; mask: string }>();
        const myFingerprints = new Set(
          (myAccts.results ?? []).map((a) => `${a.institution_id}|${a.mask}`),
        );
        if (myFingerprints.size > 0) {
          // Sibling D1 account ids — accounts on other household members
          // whose (institution, mask) match one of mine.
          const otherPh = otherIds.map(() => "?").join(",");
          const { results: sibAccts } = await env.DB_CORE
            .prepare(
              `SELECT id, institution_id, mask FROM accounts
               WHERE user_id IN (${otherPh}) AND mask IS NOT NULL AND institution_id IS NOT NULL`,
            )
            .bind(...otherIds)
            .all<{ id: string; institution_id: string; mask: string }>();
          const sibAcctIds = (sibAccts ?? [])
            .filter((a) => myFingerprints.has(`${a.institution_id}|${a.mask}`))
            .map((a) => a.id);
          if (sibAcctIds.length > 0) {
            // Pull sibling transactions in this batch's date window.
            // CROSS-TENANT read: sibAcctIds belong to OTHER household members.
            // Under the chosen Postgres store they co-locate with the syncing
            // user, so `ledger` is correct; under a per-user D1-shard fallback
            // these rows could live on another shard and would need fan-out.
            const sibPh = sibAcctIds.map(() => "?").join(",");
            const { results: sibTxns } = await ledger
              .prepare(
                `SELECT date, amount_cents,
                        LOWER(IFNULL(merchant_name, name)) AS merchant_lower
                 FROM transactions
                 WHERE account_id IN (${sibPh}) AND date >= ? AND date <= ?`,
              )
              .bind(...sibAcctIds, minDate, maxDate)
              .all<{ date: string; amount_cents: number; merchant_lower: string }>();
            for (const r of sibTxns ?? []) {
              householdSiblingKeys.add(`${r.date}|${r.amount_cents}|${r.merchant_lower}`);
            }
          }
        }
      }
    }
  } catch (err) {
    // Best-effort: if household lookup fails, fall back to single-user
    // dedup. Surfacing this would block sync for an unrelated reason.
    log.warn("household_dedup_lookup_failed", { err });
  }

  // Pending → posted promotion. Plaid's legacy /transactions/get (used on
  // first sync of the 90-day window) issues a NEW transaction_id when a
  // pending row clears. Without this we'd skip the new row entirely as a
  // re-link dup, leaving the existing row stuck displaying "Pending"
  // forever. Promote the existing row: flip pending → 0, adopt the new
  // plaid_transaction_id so future /sync `modified` arrays can target it,
  // AND refresh amount_cents/date/name/merchant_name from the posted
  // version — the posted charge is the authoritative one (a pending hold's
  // amount is often provisional; a restaurant tip is the canonical example).
  // Refreshing these is a no-op for the tuple-matched path below (its match
  // criteria already requires date+amount+merchant to be identical) and only
  // actually changes anything for the pending_transaction_id path, where a
  // drifted amount is exactly why the tuple match wouldn't have fired.
  interface PendingPromotion {
    existingId: string; newPlaidId: string;
    amountCents: number; date: string; name: string; merchantName: string | null;
  }
  const pendingPromotions: PendingPromotion[] = [];

  const dedupedUsable = usable.filter((t) => {
    const decision = resolveTransactionDedup(
      t, existingKeys, existingPlaidIds, pendingRefMap, householdSiblingKeys, existingByTuple,
    );
    if (decision.action === "promote") {
      pendingPromotions.push({
        existingId: decision.existingId, newPlaidId: t.transaction_id,
        amountCents: Math.round(t.amount * 100), date: t.date, name: t.name,
        merchantName: t.merchant_name ?? null,
      });
    }
    return decision.action === "insert";
  });
  if (dedupedUsable.length < usable.length) {
    log.info("relink_dedup", {
      userId,
      skipped: usable.length - dedupedUsable.length,
      promoted: pendingPromotions.length,
    });
  }

  // Promotion safety net: the existing-row fetch above is windowed by date,
  // so an id that already lives on a row OUTSIDE the window (Plaid moved the
  // date across the window edge) can still reach here. Adopting it would
  // violate the plaid_transaction_id UNIQUE index and fail the whole batch —
  // verify each adoptee id is genuinely absent and drop the collisions.
  if (pendingPromotions.length > 0) {
    const CHUNK = 80; // D1 bound-parameter limit headroom
    const taken = new Set<string>();
    for (let i = 0; i < pendingPromotions.length; i += CHUNK) {
      const ids = pendingPromotions.slice(i, i + CHUNK).map((p) => p.newPlaidId);
      const idPh = ids.map(() => "?").join(",");
      const { results } = await ledger
        .prepare(
          `SELECT plaid_transaction_id FROM transactions
           WHERE user_id = ? AND plaid_transaction_id IN (${idPh})`,
        )
        .bind(userId, ...ids)
        .all<{ plaid_transaction_id: string }>();
      for (const r of results ?? []) taken.add(r.plaid_transaction_id);
    }
    if (taken.size > 0) {
      log.warn("pending_promotion_id_collision_skipped", {
        userId,
        skipped: taken.size,
      });
      const kept = pendingPromotions.filter((p) => !taken.has(p.newPlaidId));
      pendingPromotions.length = 0;
      pendingPromotions.push(...kept);
    }
  }

  // Apply pending promotions before the main insert batch. Packed into a
  // single D1 batch — a 500-page sync was previously serialising 500 D1
  // round-trips here (≈2-5s of avoidable wall time on the hot path).
  if (pendingPromotions.length > 0) {
    await ledger.batch(
      pendingPromotions.map((p) =>
        ledger
          .prepare(
            `UPDATE transactions
               SET pending = 0,
                   plaid_transaction_id = ?,
                   amount_cents = ?,
                   date = ?,
                   name = ?,
                   merchant_name = ?,
                   updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE id = ? AND user_id = ?`,
          )
          .bind(p.newPlaidId, p.amountCents, p.date, p.name, p.merchantName, p.existingId, userId),
      ),
    );
  }

  // Generate stable D1 row ids up-front so the embedding upsert (after the
  // batch) can reference the same id Vectorize stores.
  const rowIds = dedupedUsable.map(() => crypto.randomUUID());

  if (dedupedUsable.length === 0) return 0;

  // merchant_intelligence was already pulled earlier (before categorization)
  // so the rule + PFC paths could use Enrich's entity_ids. Reuse the same
  // map here for the INSERT — no duplicate D1 round-trip.

  await ledger.batch(
    dedupedUsable.map((t, i) => {
      const cat = categorized.get(t.transaction_id);
      const systemCategoryId = systemHits.get(t.transaction_id) ?? null;
      const categoryId = systemCategoryId
        ?? (cat?.category ? (categoryIdByName.get(cat.category) ?? null) : null);
      // Logo precedence (Enrich-only, post-migration 0024):
      //   1. merchant_intelligence.logo_url       — Enrich's merchant logo
      //   2. merchant_intelligence.brand_logo_url — Enrich's parent-brand fallback
      //   3. Plaid transaction-level logo_url     — for merchants Enrich
      //      hasn't yet processed (placeholder row still pending). Daily
      //      drain at 02:00 UTC catches up; on the next sync after drain
      //      the row's cached logoUrl wins via this precedence.
      // The legacy domain-guess path (lib/merchants/logo.ts) was retired
      // once Enrich went live — Enrich's coverage made the guessing layer
      // dead weight and the failed-guess 404s polluted the browser console.
      const desc      = t.merchant_name ?? t.name;
      const cached    = intelligence.get(desc);
      // Entity columns: Enrich first (pass-through recipient precision),
      // free payload ids as fallback so first-sight rows aren't blank.
      // The ON CONFLICT COALESCE below lets a later Enrich-backed sync
      // upgrade a payload-stamped value.
      const payloadIds = payloadEntityIds(t);
      const logoUrl   = cached?.logoUrl
        ?? cached?.brandLogoUrl
        ?? (t.logo_url && t.logo_url.startsWith("http") ? t.logo_url : null);
      // category_source: 'system' wins (detectSystemCategory hit), else
      // whatever the categorization layer chose (rule/pfc/ai), else null
      // for uncategorized rows. Lets the UI distinguish a Plaid-suggested
      // category from a user-set one without overloading ai_confidence.
      const categorySource: "system" | "rule" | "pfc" | "ai" | null =
        systemCategoryId ? "system"
        : cat?.category   ? cat.source
        : null;
      return ledger
        .prepare(
          `INSERT INTO transactions
             (id, user_id, account_id, amount_cents, date, name, merchant_name,
              merchant_name_normalized, category_id, ai_confidence, category_source,
              merchant_logo_url, merchant_entity_id, counterparty_entity_id,
              pending, plaid_transaction_id, is_manual,
              location_city, location_region, location_country, location_lat, location_lon,
              payment_channel, txn_datetime, authorized_datetime,
              pfc_primary, pfc_detailed, pfc_confidence, enrichment_data)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0,
                   ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(plaid_transaction_id) DO UPDATE SET
             account_id               = excluded.account_id,
             amount_cents             = excluded.amount_cents,
             date                     = excluded.date,
             name                     = excluded.name,
             merchant_name            = excluded.merchant_name,
             merchant_name_normalized = excluded.merchant_name_normalized,
             -- Once a category is set, NEVER overwrite it on resync.
             -- Plaid sends rows in the modified array liberally (pending->posted
             -- promotion, merchant-name refinement, amount finalization)
             -- and the previous behavior re-resolved rule/pfc/ai rows on
             -- every modification — meaning a user's view of their
             -- categories silently changed overnight whenever Enrich
             -- populated new data. Stable categories beat self-healing
             -- ones; users can re-fan via "Apply rules" if they want
             -- updated rules to retroactively touch existing rows.
             -- Only fill when the current row is uncategorized.
             category_id              = COALESCE(transactions.category_id,     excluded.category_id),
             ai_confidence            = CASE WHEN transactions.category_id IS NULL
                                             THEN excluded.ai_confidence
                                             ELSE transactions.ai_confidence END,
             category_source          = CASE WHEN transactions.category_id IS NULL
                                             THEN excluded.category_source
                                             ELSE transactions.category_source END,
             merchant_logo_url        = COALESCE(excluded.merchant_logo_url, transactions.merchant_logo_url),
             -- Entity ids can land late (enrich-drain runs daily, so the
             -- first sync of a brand-new merchant won't have one). COALESCE
             -- backfills the row on the next sync when Enrich has caught up.
             merchant_entity_id       = COALESCE(excluded.merchant_entity_id, transactions.merchant_entity_id),
             counterparty_entity_id   = COALESCE(excluded.counterparty_entity_id, transactions.counterparty_entity_id),
             pending                  = excluded.pending,
             -- Enrichment fields (0140): COALESCE like the logo/entity columns
             -- above — a redelivery that temporarily omits a field (or an
             -- older cached page) must never blank out a value we already have.
             location_city            = COALESCE(excluded.location_city, transactions.location_city),
             location_region          = COALESCE(excluded.location_region, transactions.location_region),
             location_country         = COALESCE(excluded.location_country, transactions.location_country),
             location_lat             = COALESCE(excluded.location_lat, transactions.location_lat),
             location_lon             = COALESCE(excluded.location_lon, transactions.location_lon),
             payment_channel          = COALESCE(excluded.payment_channel, transactions.payment_channel),
             txn_datetime             = COALESCE(excluded.txn_datetime, transactions.txn_datetime),
             authorized_datetime      = COALESCE(excluded.authorized_datetime, transactions.authorized_datetime),
             pfc_primary              = COALESCE(excluded.pfc_primary, transactions.pfc_primary),
             pfc_detailed             = COALESCE(excluded.pfc_detailed, transactions.pfc_detailed),
             pfc_confidence           = COALESCE(excluded.pfc_confidence, transactions.pfc_confidence),
             enrichment_data          = COALESCE(excluded.enrichment_data, transactions.enrichment_data),
             updated_at               = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
        )
        .bind(
          rowIds[i]!,
          userId,
          accountMap.get(t.account_id)!,
          Math.round(t.amount * 100),
          t.date,
          t.name,
          t.merchant_name ?? null,
          cat?.merchantName ?? t.merchant_name ?? t.name,
          categoryId,
          cat?.confidence ?? "low",
          categorySource,
          logoUrl,
          cached?.entityId             ?? payloadIds.merchantEntityId,
          cached?.counterpartyEntityId ?? payloadIds.counterpartyEntityId,
          t.pending ? 1 : 0,
          t.transaction_id,
          t.location?.city    ?? null,
          t.location?.region  ?? null,
          t.location?.country ?? null,
          t.location?.lat     ?? null,
          t.location?.lon     ?? null,
          t.payment_channel   ?? null,
          t.datetime            ?? null,
          t.authorized_datetime ?? null,
          t.personal_finance_category?.primary          ?? null,
          t.personal_finance_category?.detailed         ?? null,
          t.personal_finance_category?.confidence_level ?? null,
          buildEnrichmentData(t),
        );
    }),
  );

  // ── Vectorize embedding upsert (async, non-blocking) ─────────────────────
  // The sync return value doesn't depend on embeddings landing; a Vectorize
  // outage must never delay a Plaid sync. Errors logged and dropped — the
  // daily-cron backfill re-covers anything missed. Metadata carries the
  // user's resolved budget method + bucket (specs/ai-features.md); for brand
  // new rows the per-txn mapping usually doesn't exist yet (AI mapping is
  // lazy) — the mapping-write paths refresh the metadata when it lands.
  void (async () => {
    // Skip ids the ON CONFLICT path resolved to an EXISTING row — embedding
    // under the unused fresh id would orphan a vector on every
    // pending→posted modification sync.
    const insertedIds = new Set<string>();
    for (let i = 0; i < rowIds.length; i += 90) {
      const ids = rowIds.slice(i, i + 90);
      const ph = ids.map(() => "?").join(",");
      const { results } = await ledger
        .prepare(`SELECT id FROM transactions WHERE user_id = ? AND id IN (${ph})`)
        .bind(userId, ...ids)
        .all<{ id: string }>();
      for (const r of results ?? []) insertedIds.add(r.id);
    }
    if (insertedIds.size === 0) return;

    const { resolveTransactionMappings } = await import("@/lib/budget-methods/mapping");
    const { upsertTransactionEmbeddings } = await import("@/lib/ai/embeddings");
    const mappings = await resolveTransactionMappings(env, userId, [...insertedIds]);
    await upsertTransactionEmbeddings(
      dedupedUsable.flatMap((t, i) => {
        const id = rowIds[i]!;
        if (!insertedIds.has(id)) return [];
        const cat = categorized.get(t.transaction_id);
        const m = mappings.get(id) ?? null;
        return [{
          transactionId: id,
          userId,
          merchant: cat?.merchantName ?? t.merchant_name ?? t.name,
          name: t.name,
          category: cat?.category ?? "Other",
          amount: t.amount,
          date: t.date,
          budgetMethod: m?.method ?? null,
          bucketOrCategory: m?.bucketOrCategory ?? null,
          methodSpecificId: m?.methodSpecificId ?? null,
        }];
      }),
      env,
    );
  })().catch((err) => log.warn("vectorize_upsert_failed", { userId, err: String(err) }));

  // Auto-apply transaction → manual debt/goal links (migration 0057). Posted
  // rows only; idempotent on the source plaid_transaction_id. Best-effort —
  // a link-apply failure must never fail the sync that persisted the txns.
  try {
    const linkInputs: PostedTxnForLink[] = dedupedUsable.map((t) => {
      const desc = t.merchant_name ?? t.name;
      return {
        sourceTransactionId: t.transaction_id,
        rawMerchant:         desc,
        entityId:            intelligence.get(desc)?.entityId
                               ?? payloadEntityIds(t).merchantEntityId,
        absAmountCents:      Math.abs(Math.round(t.amount * 100)),
        pending:             !!t.pending,
      };
    });
    await applyTransactionLinks(env.DB_CORE, userId, householdId, linkInputs);
  } catch (err) {
    log.error("applyTransactionLinks failed", { userId, error: String(err) });
  }

  // Bucket → goal/debt links (migration 0099): a transaction mapped to a
  // linked envelope/zero-based category while PENDING was skipped at mapping
  // time — apply it now that this sync posted it (both promotion paths keep
  // the ledger row id, so the mapping still points at the row). Idempotent
  // on the source-key UNIQUE; gated on the budget owner having any active
  // link, so the common case adds one D1 read. Best-effort by contract.
  try {
    const { applyBucketLinksAfterSync } = await import("@/lib/budget-methods/target-links");
    await applyBucketLinksAfterSync(env, userId, {
      promotedRowIds: pendingPromotions.map((p) => p.existingId),
      postedPlaidIds: dedupedUsable.filter((t) => !t.pending).map((t) => t.transaction_id),
    });
  } catch (err) {
    log.error("applyBucketLinksAfterSync failed", { userId, error: String(err) });
  }

  return dedupedUsable.length;
}

export async function deleteTransactions(userId: string, plaidTxIds: string[], envArg?: CompoundEnv): Promise<number> {
  if (plaidTxIds.length === 0) return 0;
  const env = await resolveEnv(envArg);
  const ledger = ledgerForUser(userId, env);

  // D1's real per-statement bound-parameter cap is ~100. A /transactions/sync
  // page can report well over that many removed ids (large statement-import
  // cleanups, dedup sweeps) — an unchunked IN-list on the SELECT or DELETE
  // below would throw "too many SQL variables", and since the sync cursor
  // has already advanced past this page, the retry would refetch the
  // identical page and wedge the Item permanently. Chunk at the same CHUNK
  // size the pending-promotion collision check above uses (~200 lines up)
  // for the same reason (one bind for userId alongside the id list).
  const CHUNK = 80;
  const internalIds: string[] = [];
  let changes = 0;
  for (let i = 0; i < plaidTxIds.length; i += CHUNK) {
    const chunk = plaidTxIds.slice(i, i + CHUNK);
    const ph = chunk.map(() => "?").join(",");

    // Grab our internal ids first so the matching Vectorize embeddings can
    // be deleted too (vector ids are transactions.id, not the plaid id).
    const { results } = await ledger
      .prepare(
        `SELECT id FROM transactions
         WHERE user_id = ? AND plaid_transaction_id IN (${ph})`,
      )
      .bind(userId, ...chunk)
      .all<{ id: string }>();
    internalIds.push(...(results ?? []).map((r) => r.id));

    const res = await ledger
      .prepare(
        `DELETE FROM transactions
         WHERE user_id = ? AND plaid_transaction_id IN (${ph})`,
      )
      .bind(userId, ...chunk)
      .run();
    changes += res.meta?.changes ?? 0;
  }

  if (internalIds.length > 0) {
    waitUntil(
      import("@/lib/ai/embeddings")
        .then(({ deleteTransactionEmbeddings }) => deleteTransactionEmbeddings(internalIds, env))
        .catch((err) => log.warn("vectorize_delete_failed", { userId, err: String(err) })),
    );
  }

  return changes;
}

// ── initialSync ──────────────────────────────────────────────────────────────

export async function initialSync(plaidItemId: string, envArg?: CompoundEnv): Promise<SyncStats> {
  const loaded = await loadItem(plaidItemId, envArg);
  if (!loaded) throw new Error(`Plaid item not found: ${plaidItemId}`);
  // A disconnected Item must never sync. Plaid can keep delivering already-queued
  // webhooks for a few minutes after /item/remove (or if removal failed), and a
  // sync here would both RE-INGEST transactions the user removed AND flip the row
  // back to 'active' — the bug where a disconnect "didn't stick" and the bank's
  // accounts reappeared (2026-06-22). The webhook ack still succeeds; we just no-op.
  if (loaded.item.status === "disconnected") {
    log.info("sync_skipped_disconnected", { plaidItemId, stage: "initial" });
    return { added: 0, modified: 0, removed: 0 };
  }
  const { item, accessToken } = loaded;

  const plaid = createPlaidClient();
  const today = new Date();
  const start = new Date(today);
  start.setMonth(start.getMonth() - 24);

  const stats: SyncStats = { added: 0, modified: 0, removed: 0 };
  let offset = 0;
  const PAGE = 500;
  // Plaid returns the same accounts[] balance snapshot on every page; keep
  // the most recent and apply it ONCE after the loop drains rather than
  // re-writing the account rows per page (a 24-month first link is many
  // pages — that was N redundant D1 balance batches per sync).
  let latestAccounts: PlaidAccountBalance[] = [];

  try {
    while (true) {
      const { data } = await callPlaid(() =>
        plaid.transactionsGet({
          access_token: accessToken,
          start_date: start.toISOString().split("T")[0]!,
          end_date: today.toISOString().split("T")[0]!,
          options: { count: PAGE, offset },
        })
      );

      const txs = data.transactions as unknown as PlaidTx[];
      stats.added += await upsertTransactions(item.user_id, txs, envArg);

      // Piggyback a balance refresh — /transactions/get returns the same
      // accounts[] shape that /accounts/balance/get does, so we update
      // local cached balances at no extra Plaid cost. Captured per page,
      // written once after the loop (see latestAccounts above).
      latestAccounts = data.accounts as unknown as PlaidAccountBalance[];

      offset += txs.length;
      if (offset >= data.total_transactions || txs.length === 0) break;
    }

    await applyAccountBalances(item.user_id, latestAccounts, envArg);

    const env = await resolveEnv(envArg);
    await env.DB_CORE
      .prepare(
        `UPDATE plaid_items SET
           cursor         = '',
           status         = 'active',
           last_synced_at = ?,
           last_error     = NULL,
           last_error_at  = NULL,
           updated_at     = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE item_id = ? AND status != 'disconnected'`,
      )
      .bind(new Date().toISOString(), plaidItemId)
      .run();

    // Pair up account-to-account transfers ingested in this sync. Done after
    // all pages drained so we catch the case where outflow + inflow land on
    // different pages. Errors are non-fatal — pairing can retry from the
    // daily cron if anything throws here.
    void runPairingForUser(item.user_id, envArg).catch((err) =>
      log.error("initial_sync_pairing_failed", { userId: item.user_id, plaidItemId, err }),
    );

    // A backfill (e.g. adding a second bank) lands 24 months of rows into
    // closed months while an existing user's dashboard aggregate cache may be
    // warm — bust it so the next render reflects the new history. New-user
    // first link has a cold cache, so this is a cheap no-op there.
    void invalidateRecurringCaches(item.user_id, env).catch((err) =>
      log.error("initial_cache_invalidation_failed", { userId: item.user_id, plaidItemId, err }),
    );

    writeMetric(await resolveEnv(envArg), "plaid.sync.completed", {
      value:  stats.added,
      value2: stats.modified,
      label1: "initial",
    });

    return stats;
  } catch (err) {
    // PRODUCT_NOT_READY is the expected response when /transactions/get is
    // called immediately after Plaid Link — Plaid hasn't pulled the
    // transactions yet. Return empty stats and leave cursor=null so the
    // next webhook (INITIAL_UPDATE / SYNC_UPDATES_AVAILABLE) re-triggers
    // this same path. Throwing would mark the item failed and stop
    // future syncs from being enqueued.
    const e = err as { response?: { data?: { error_code?: string } } };
    if (e?.response?.data?.error_code === "PRODUCT_NOT_READY") {
      log.info("initial_sync_not_ready", { plaidItemId });
      // Stamp last_synced_at so the UI shows "Last synced" rather than
      // "Sync pending…" indefinitely. cursor stays null so the next run
      // (via webhook or reconciliation) still uses initialSync / transactionsGet.
      const env = await resolveEnv(envArg);
      await env.DB_CORE
        .prepare(
          `UPDATE plaid_items SET last_synced_at = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE item_id = ?`,
        )
        .bind(new Date().toISOString(), plaidItemId)
        .run();
      return stats;
    }
    const info = classifyPlaidError(err);
    await recordItemError(plaidItemId, info, envArg);
    writeMetric(await resolveEnv(envArg), "plaid.sync.failed", {
      label1: "initial",
      label2: (info as { category?: string }).category ?? "unknown",
    });
    throw err;
  }
}

// ── incrementalSync ──────────────────────────────────────────────────────────

export async function incrementalSync(plaidItemId: string, envArg?: CompoundEnv): Promise<SyncStats> {
  const loaded = await loadItem(plaidItemId, envArg);
  if (!loaded) throw new Error(`Plaid item not found: ${plaidItemId}`);
  // See initialSync: a disconnected Item must never sync (no re-ingest, no
  // status resurrection). No-op so the webhook/queue message still acks.
  if (loaded.item.status === "disconnected") {
    log.info("sync_skipped_disconnected", { plaidItemId, stage: "incremental" });
    return { added: 0, modified: 0, removed: 0 };
  }
  const { item, accessToken } = loaded;

  if (item.cursor === null) {
    return initialSync(plaidItemId, envArg);
  }

  const plaid = createPlaidClient();
  const stats: SyncStats = { added: 0, modified: 0, removed: 0 };
  let cursor = item.cursor;
  // Same accounts[] balance snapshot arrives on every /sync page; keep the
  // latest and write it once after the loop instead of per page.
  let latestAccounts: PlaidAccountBalance[] = [];

  try {
    while (true) {
      const { data } = await callPlaid(() =>
        plaid.transactionsSync({ access_token: accessToken, cursor })
      );

      stats.added    += await upsertTransactions(item.user_id, data.added    as unknown as PlaidTx[], envArg);
      stats.modified += await upsertTransactions(item.user_id, data.modified as unknown as PlaidTx[], envArg);
      stats.removed  += await deleteTransactions(item.user_id, data.removed.map((r) => r.transaction_id), envArg);

      // Piggyback a balance refresh — /transactions/sync returns an
      // accounts[] payload with current/available balances on every
      // page. Captured here, written once after the loop drains so a
      // multi-page sync doesn't re-write the account rows per page.
      latestAccounts = data.accounts as unknown as PlaidAccountBalance[];

      cursor = data.next_cursor;

      // Persist the cursor after every page so a mid-loop crash resumes
      // from the right place — but DO NOT stamp last_synced_at here, or
      // a partial-page failure leaves the item looking fresh and the
      // reconciliation 6h staleness gate never re-enqueues the tail.
      // last_synced_at is stamped once after the loop drains successfully.
      const envPage = await resolveEnv(envArg);
      await envPage.DB_CORE
        .prepare(
          `UPDATE plaid_items SET
             cursor     = ?,
             status     = 'active',
             transactions_update_status = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE item_id = ? AND status != 'disconnected'`,
        )
        .bind(cursor, data.transactions_update_status ?? null, plaidItemId)
        .run();

      if (!data.has_more) break;
    }

    // All pages drained — apply the freshest balance snapshot once, then
    // mark the sync as complete.
    await applyAccountBalances(item.user_id, latestAccounts, envArg);

    const env = await resolveEnv(envArg);
    await env.DB_CORE
      .prepare(
        `UPDATE plaid_items SET
           last_synced_at = ?,
           last_error     = NULL,
           last_error_at  = NULL,
           updated_at     = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE item_id = ?`,
      )
      .bind(new Date().toISOString(), plaidItemId)
      .run();

    // Pair newly-ingested transfers (see initialSync for rationale).
    void runPairingForUser(item.user_id, envArg).catch((err) =>
      log.error("incremental_sync_pairing_failed", { userId: item.user_id, plaidItemId, err }),
    );

    // Proactive budget-threshold alerts (Spec 1) — only when this sync landed
    // new/changed spend, so a pure balance refresh never re-scans. Self-
    // deduping per (tier, category, month) and fail-soft, so it can run fire-
    // and-forget without affecting the sync result. Skipped on initialSync
    // (the 24-month backfill) to avoid a connect-time alert storm, mirroring
    // the recurring_detected baseline suppression.
    if (stats.added + stats.modified > 0) {
      void checkBudgetThresholds(item.user_id, env).catch((err) =>
        log.error("incremental_budget_alerts_failed", { userId: item.user_id, plaidItemId, err }),
      );
    }

    // Any txn add/modify/remove (incl. a backfill landing rows into a closed
    // month) invalidates the cached dashboard cash-flow / prev-3-month
    // aggregates + recurring caches. Eager bust so the next dashboard render
    // reflects the sync instead of waiting out the 6h/25h TTL. Fire-and-forget.
    if (stats.added + stats.modified + stats.removed > 0) {
      void invalidateRecurringCaches(item.user_id, env).catch((err) =>
        log.error("incremental_cache_invalidation_failed", { userId: item.user_id, plaidItemId, err }),
      );
    }

    writeMetric(env, "plaid.sync.completed", {
      value:  stats.added,
      value2: stats.modified,
      label1: "incremental",
    });
    writeMetric(env, "plaid.sync.removed", { value: stats.removed, label1: "incremental" });

    return stats;
  } catch (err) {
    const info = classifyPlaidError(err);
    await recordItemError(plaidItemId, info, envArg);
    writeMetric(await resolveEnv(envArg), "plaid.sync.failed", {
      label1: "incremental",
      label2: (info as { category?: string }).category ?? "unknown",
    });
    throw err;
  }
}

// ── PlaidOnboardingWorkflow step functions ──────────────────────────────────
//
// The workflow (src/workers/workflows/plaid-onboarding.ts) drives pagination
// itself so EACH page is a durable, checkpointed step: a retry resumes at the
// failed page instead of re-pulling 24 months (and re-running AI
// categorization) from the top. They reuse the idempotent upsertTransactions /
// applyAccountBalances above, so re-running a single page never double-counts
// (every write is keyed on plaid_transaction_id / last-write balances). And
// because each page is its own step → its own worker invocation, the heavy
// first-link backfill gets a fresh CPU budget per page instead of fighting the
// 10s cap as one blob.
//
// The monolithic initialSync / incrementalSync above remain the PLAID_QUEUE
// path (the default + the workflow's fallback) and are intentionally untouched.

export type SyncMode = "initial" | "incremental";

export interface SyncPosition {
  mode:   SyncMode;
  /** /sync cursor (incremental). null = start an initial offset-paged backfill. */
  cursor: string | null;
  /** /transactions/get offset (initial mode). */
  offset: number;
}

export interface SyncPageOutcome {
  added:    number;
  modified: number;
  removed:  number;
  /** Feed this to the NEXT page step. */
  position: SyncPosition;
  /** No more pages. */
  done:     boolean;
  /** Plaid returned PRODUCT_NOT_READY on a fresh link — finalize must leave
   *  cursor null so a later webhook re-triggers onboarding. */
  notReady: boolean;
}

const WORKFLOW_INITIAL_PAGE = 500;

/** Initial offset-paging stops when we've fetched everything Plaid reported, or
 *  a page came back empty (guards a short/empty final page from looping). Pure
 *  + exported so the off-by-one is unit-tested. */
export function isInitialBackfillDone(
  nextOffset: number,
  totalTransactions: number,
  pageLength: number,
): boolean {
  return nextOffset >= totalTransactions || pageLength === 0;
}

/** Where a workflow run starts: cursor=null → initial offset paging; otherwise
 *  resume incremental /sync from the stored cursor. */
export async function startSyncPosition(plaidItemId: string, envArg?: CompoundEnv): Promise<SyncPosition> {
  const loaded = await loadItem(plaidItemId, envArg);
  if (!loaded) throw new Error(`Plaid item not found: ${plaidItemId}`);
  return loaded.item.cursor === null
    ? { mode: "initial",     cursor: null,               offset: 0 }
    : { mode: "incremental", cursor: loaded.item.cursor, offset: 0 };
}

/** Fetch + persist ONE page from `pos`. Idempotent on retry. */
export async function syncOnePage(
  plaidItemId: string,
  pos: SyncPosition,
  envArg?: CompoundEnv,
): Promise<SyncPageOutcome> {
  const loaded = await loadItem(plaidItemId, envArg);
  if (!loaded) throw new Error(`Plaid item not found: ${plaidItemId}`);
  // See initialSync: a disconnected Item must never sync. Return a done outcome
  // so the workflow finishes cleanly without ingesting or re-activating.
  if (loaded.item.status === "disconnected") {
    log.info("sync_skipped_disconnected", { plaidItemId, stage: "workflow" });
    return { added: 0, modified: 0, removed: 0, position: pos, done: true, notReady: false };
  }
  const { item, accessToken } = loaded;
  const plaid = createPlaidClient();

  try {
    if (pos.mode === "initial") {
      const today = new Date();
      const start = new Date(today);
      start.setMonth(start.getMonth() - 24);
      const { data } = await callPlaid(() =>
        plaid.transactionsGet({
          access_token: accessToken,
          start_date:   start.toISOString().split("T")[0]!,
          end_date:     today.toISOString().split("T")[0]!,
          options:      { count: WORKFLOW_INITIAL_PAGE, offset: pos.offset },
        }),
      );
      const txs = data.transactions as unknown as PlaidTx[];
      const added = await upsertTransactions(item.user_id, txs, envArg);
      const nextOffset = pos.offset + txs.length;
      const done = isInitialBackfillDone(nextOffset, data.total_transactions, txs.length);
      if (done) {
        await applyAccountBalances(item.user_id, data.accounts as unknown as PlaidAccountBalance[], envArg);
      }
      return { added, modified: 0, removed: 0, position: { mode: "initial", cursor: null, offset: nextOffset }, done, notReady: false };
    }

    // incremental — cursor-based /sync
    const { data } = await callPlaid(() =>
      plaid.transactionsSync({ access_token: accessToken, cursor: pos.cursor ?? undefined }),
    );
    const added    = await upsertTransactions(item.user_id, data.added    as unknown as PlaidTx[], envArg);
    const modified = await upsertTransactions(item.user_id, data.modified as unknown as PlaidTx[], envArg);
    const removed  = await deleteTransactions(item.user_id, data.removed.map((r) => r.transaction_id), envArg);
    const nextCursor = data.next_cursor;

    // Persist the cursor per page (resume point); last_synced_at waits for finalize.
    const env = await resolveEnv(envArg);
    await env.DB_CORE
      .prepare(`UPDATE plaid_items SET cursor = ?, status = 'active', transactions_update_status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE item_id = ? AND status != 'disconnected'`)
      .bind(nextCursor, data.transactions_update_status ?? null, plaidItemId)
      .run();

    const done = !data.has_more;
    if (done) {
      await applyAccountBalances(item.user_id, data.accounts as unknown as PlaidAccountBalance[], envArg);
    }
    return { added, modified, removed, position: { mode: "incremental", cursor: nextCursor, offset: 0 }, done, notReady: false };
  } catch (err) {
    // PRODUCT_NOT_READY: Plaid hasn't pulled txns yet right after Link. Treat as
    // "done, not ready" so finalize leaves cursor null and a webhook re-triggers.
    const e = err as { response?: { data?: { error_code?: string } } };
    if (pos.mode === "initial" && e?.response?.data?.error_code === "PRODUCT_NOT_READY") {
      log.info("workflow_sync_not_ready", { plaidItemId });
      return { added: 0, modified: 0, removed: 0, position: pos, done: true, notReady: true };
    }
    const info = classifyPlaidError(err);
    await recordItemError(plaidItemId, info, envArg);
    throw err;
  }
}

/** Stamp completion. notReady → leave cursor null (webhook re-triggers). Else
 *  mark synced + flip a null cursor (initial mode) to '' so future syncs use
 *  /sync; COALESCE leaves an advanced incremental cursor untouched. */
export async function finalizeSync(plaidItemId: string, notReady: boolean, envArg?: CompoundEnv): Promise<void> {
  const env = await resolveEnv(envArg);
  if (notReady) {
    await env.DB_CORE
      .prepare(`UPDATE plaid_items SET last_synced_at = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE item_id = ?`)
      .bind(new Date().toISOString(), plaidItemId)
      .run();
    return;
  }
  await env.DB_CORE
    .prepare(
      `UPDATE plaid_items SET
         cursor         = COALESCE(cursor, ''),
         status         = 'active',
         last_synced_at = ?,
         last_error     = NULL,
         last_error_at  = NULL,
         updated_at     = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE item_id = ? AND status != 'disconnected'`,
    )
    .bind(new Date().toISOString(), plaidItemId)
    .run();

  // Workflow-driven backfill complete — bust the user's dashboard aggregate +
  // recurring caches (the per-page upserts may have landed rows into closed
  // months). One cheap lookup for the owner; fire-and-forget invalidation.
  const owner = await env.DB_CORE
    .prepare("SELECT user_id FROM plaid_items WHERE item_id = ? LIMIT 1")
    .bind(plaidItemId)
    .first<{ user_id: string }>()
    .catch(() => null);
  if (owner?.user_id) {
    void invalidateRecurringCaches(owner.user_id, env).catch((err) =>
      log.error("finalize_cache_invalidation_failed", { userId: owner.user_id, plaidItemId, err }),
    );
  }
}

/**
 * Run both transfer-pairing passes for a user. Exported so the daily cron
 * can call it directly on a user-by-user basis for the retry path.
 *
 * Pass 1: pair Plaid-tagged transfers — both account-to-account moves
 *         (accountTransferId) AND credit-card payments (ccPaymentId).
 *         Auto-confirmed at high confidence when a unique pair is found.
 * Pass 2: heuristic pairing across remaining un-tagged transactions —
 *         inserted as 'suggested' for user review.
 */
export async function runPairingForUser(userId: string, envArg?: CompoundEnv): Promise<void> {
  const env = await resolveEnv(envArg);
  const { accountTransferId, ccPaymentId } = await ensureSystemCategories(userId, env);
  await pairPlaidTaggedTransfers(userId, [accountTransferId, ccPaymentId], env);
  await runHeuristicPairingPass(userId, env);
}

// ── applyAccountBalances ─────────────────────────────────────────────────────

/**
 * Apply a list of Plaid account balances to the local `accounts` table.
 * Shared by refreshAccountBalances (explicit /accounts/balance/get call)
 * and the transactions-sync paths, which receive an `accounts[]` array
 * alongside transaction deltas at no extra Plaid cost.
 */
async function applyAccountBalances(
  userId: string,
  balances: PlaidAccountBalance[],
  envArg?: CompoundEnv,
): Promise<number> {
  if (balances.length === 0) return 0;
  const env = await resolveEnv(envArg);
  const now = new Date().toISOString();

  // Packed into a single D1 batch so a paginated sync doesn't serialize
  // one round-trip per (page × account). Typical Plaid Item has 3-5
  // accounts; 10-page sync was previously 30-50 sequential UPDATEs.
  const stmts = balances.map((b) => {
    const current = b.balances.current;
    const available = b.balances.available ?? null;
    const availableCents = available === null ? null : Math.round(available * 100);
    // Plaid's `current` is nullable (documented — some brokerage/liability rows
    // in the accounts[] snapshot). current_balance_cents is canonical for every
    // displayed balance + net worth (specs/plaid-integration.md), so when Plaid
    // omits it we must NOT clobber the last-known-good value with 0 — skip the
    // column entirely and only refresh available + the sync timestamps.
    if (current == null) {
      return env.DB_CORE
        .prepare(
          `UPDATE accounts SET
             available_balance_cents = ?,
             balance_updated_at      = ?,
             updated_at              = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE user_id = ? AND plaid_account_id = ?`,
        )
        .bind(availableCents, now, userId, b.account_id);
    }
    return env.DB_CORE
      .prepare(
        `UPDATE accounts SET
           current_balance_cents   = ?,
           available_balance_cents = ?,
           balance_updated_at      = ?,
           updated_at              = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE user_id = ? AND plaid_account_id = ?`,
      )
      .bind(
        Math.round(current * 100),
        availableCents,
        now,
        userId,
        b.account_id,
      );
  });
  const results = await env.DB_CORE.batch(stmts);
  return results.reduce((sum, r) => sum + (r.meta?.changes ?? 0), 0);
}

// ── refreshAccountBalances ───────────────────────────────────────────────────

export async function refreshAccountBalances(plaidItemId: string, envArg?: CompoundEnv): Promise<{
  accountsUpdated: number;
}> {
  const loaded = await loadItem(plaidItemId, envArg);
  if (!loaded) throw new Error(`Plaid item not found: ${plaidItemId}`);
  const { item, accessToken } = loaded;

  try {
    const plaid = createPlaidClient();
    const { data } = await callPlaid(() =>
      plaid.accountsBalanceGet({ access_token: accessToken })
    );

    const balances = data.accounts as unknown as PlaidAccountBalance[];
    const updated = await applyAccountBalances(item.user_id, balances, envArg);
    return { accountsUpdated: updated };
  } catch (err) {
    const info = classifyPlaidError(err);
    await recordItemError(plaidItemId, info, envArg);
    throw err;
  }
}

// ── Item error recording ─────────────────────────────────────────────────────

async function recordItemError(plaidItemId: string, info: PlaidErrorInfo, envArg?: CompoundEnv): Promise<void> {
  if (info.category === "needs_reauth") {
    await markNeedsReauth(plaidItemId, info.userMessage, envArg);
    return;
  }

  const env = await resolveEnv(envArg);
  await env.DB_CORE
    .prepare(
      `UPDATE plaid_items SET
         last_error    = ?,
         last_error_at = ?,
         updated_at    = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE item_id = ?`,
    )
    .bind(info.userMessage, new Date().toISOString(), plaidItemId)
    .run();
}
