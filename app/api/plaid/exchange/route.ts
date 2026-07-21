/**
 * POST /api/plaid/exchange
 *
 * Closes the Plaid Link loop:
 *   1. Trade the browser's `public_token` for a long-lived `access_token`
 *      and `item_id` via `/item/public_token/exchange`.
 *   2. Fetch `/accounts/get` so we can seed `accounts` immediately —
 *      the user wants to see their checking/savings the moment Link closes.
 *   3. Persist `plaid_items` (encrypted access_token) + `accounts` in a
 *      single D1 batch — atomic on either-both-or-neither semantics.
 *   4. Enqueue an initial transactions sync. The consumer worker drains
 *      the queue and writes to compound-ledger; the UI realtime channel
 *      refreshes the page when rows appear.
 *
 * Idempotency: Plaid `item_id` is UNIQUE in `plaid_items`. If the same
 * item gets exchanged twice (user re-links the same bank), we surface the
 * existing row and skip the seed.
 *
 * Re-link of the SAME real-world bank under a NEW item_id (common when a user
 * retries Link): the matching account rows are repointed onto the new Item by
 * mask, and any prior Item left with zero accounts is revoked at Plaid so it
 * doesn't become a billable, webhook-firing zombie (2026-06-22 leak fix).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, rateLimited } from "@/lib/api-error";
import { rateLimitKv } from "@/lib/rate-limit";
import { createPlaidClient, callPlaid, classifyPlaidError } from "@/lib/plaid";
import { encryptPlaidAccessToken, encryptAccountMask, decryptAccountMask } from "@/lib/encryption";
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import { auditAction } from "@/lib/audit";
import { track } from "@/lib/analytics/track";
import { triggerInitialSync } from "@/lib/plaid/trigger-initial-sync";
import { invalidateAccountsForUser } from "@/lib/accounts-cache";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.plaid.exchange" });

const BodySchema = z.object({
  publicToken:     z.string().min(10),
  institutionId:   z.string().optional(),
  institutionName: z.string().optional(),
  /** Set by the client's "Connect anyway" action to bypass the cross-member
   *  household-duplicate soft-block (the user wants their own connection even
   *  though a household member already linked this account). */
  confirmDuplicate: z.boolean().optional(),
});

const PLAID_TYPE_TO_DB = (t: string): string => {
  switch (t) {
    case "depository": return "depository";
    case "credit":     return "credit";
    case "loan":       return "loan";
    case "investment": return "investment";
    default:           return "other";
  }
};

const PLAID_SUBTYPE_TO_DB = (s: string | null | undefined): string => {
  switch (s) {
    case "checking":    return "checking";
    case "savings":     return "savings";
    case "credit card": return "credit card";
    case "auto":        return "auto";
    case "mortgage":    return "mortgage";
    case "student":     return "student";
    case "home equity": return "home equity";
    case "money market":return "money market";
    case "cd":          return "cd";
    default:            return "other";
  }
};

// Plaid subtype → tax_treatment (migration 0143). Seeds the tax bucket at
// link time; unknown/liability subtypes stay NULL (untagged) — we never
// guess. The repoint path only fills a NULL (COALESCE), so a user's manual
// tag is never clobbered by a re-link.
const PLAID_SUBTYPE_TO_TAX = (s: string | null | undefined): string | null => {
  switch (s) {
    case "hsa":                     return "hsa";
    case "roth":
    case "roth 401k":               return "roth";
    case "401k":
    case "403B":
    case "457b":
    case "401a":
    case "ira":
    case "sep ira":
    case "simple ira":
    case "sarsep":
    case "keogh":
    case "pension":
    case "retirement":
    case "profit sharing plan":
    case "thrift savings plan":     return "traditional";
    case "529":                     return "529";
    case "brokerage":
    case "stock plan":
    case "mutual fund":
    case "ugma":
    case "utma":                    return "taxable";
    case "checking":
    case "savings":
    case "cd":
    case "money market":
    case "cash management":         return "cash";
    default:                        return null;
  }
};

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const body = BodySchema.safeParse(await req.json().catch(() => ({})));
  if (!body.success) return badRequest("Invalid request", body.error.issues);

  const env    = await getEnvAsync();

  // KV-backed limiter. Each exchange creates a BILLABLE Plaid Item; a per-user
  // throttle stops parallel public_token replays from racing the household
  // account-cap check (which is best-effort and runs outside a transaction).
  // 5/min is generous — a real user opens Link once or twice.
  const rl = await rateLimitKv(env.KV_CACHE, `plaid-exchange:${user.id}`, 5, 60_000);
  if (!rl.allowed) return rateLimited(Math.ceil((rl.resetAt - Date.now()) / 1000));

  const client = createPlaidClient();

  // 1. Exchange the public token.
  let accessToken: string;
  let plaidItemId: string;
  try {
    const { data } = await callPlaid(() =>
      client.itemPublicTokenExchange({ public_token: body.data.publicToken }),
    );
    accessToken = data.access_token;
    plaidItemId = data.item_id;
  } catch (err) {
    const info = classifyPlaidError(err);
    track(env, "plaid_connection_failed", {
      userId:   user.id,
      metadata: { stage: "exchange", code: info.errorCode ?? "" },
    });
    return apiError(502, info.userMessage, { code: info.errorCode });
  }

  // Once the exchange succeeds Plaid has created a live, billable Item bound
  // to `accessToken`. If ANY subsequent step fails before we persist the
  // plaid_items row, we must release that Item at Plaid — otherwise it's
  // orphaned: we hold no token to ever sync or remove it, yet Plaid keeps
  // billing us per connected account and firing webhooks that can only
  // dead-letter (the "plaid_items row not found" failure mode). Best-effort:
  // a /item/remove failure is logged but doesn't change the error we return.
  async function releaseOrphanedItem(stage: string): Promise<void> {
    try {
      await callPlaid(() => client.itemRemove({ access_token: accessToken }));
      log.warn("orphaned_item_released", { plaidItemId, stage });
    } catch (removeErr) {
      log.error("orphaned_item_release_failed", { plaidItemId, stage, removeErr });
    }
  }

  // 2. Check for an existing Item with the same plaid item_id (idempotent re-link).
  const existing = await env.DB_CORE
    .prepare("SELECT id FROM plaid_items WHERE item_id = ? AND user_id = ? LIMIT 1")
    .bind(plaidItemId, user.id)
    .first<{ id: string }>();
  if (existing) {
    // Already linked — kick a fresh sync. triggerInitialSync starts the durable
    // PlaidOnboardingWorkflow (default), falling back to PLAID_QUEUE if the
    // binding isn't deployed in this env. The consumer drains either path.
    await triggerInitialSync(env, plaidItemId, user.id);
    track(env, "plaid_reconnected", { userId: user.id });
    return NextResponse.json({ itemId: existing.id, reLinked: true });
  }

  // 3. Pull accounts so we can seed the UI immediately.
  let accounts: Array<{
    account_id: string;
    name:       string;
    mask:       string | null;
    type:       string;
    subtype:    string | null;
    balances:   { current: number | null; available: number | null };
  }>;
  let institutionName = body.data.institutionName ?? null;
  let institutionId   = body.data.institutionId   ?? null;
  try {
    const { data } = await callPlaid(() => client.accountsGet({ access_token: accessToken }));
    accounts = data.accounts.map((a) => ({
      account_id: a.account_id,
      name:       a.name,
      mask:       a.mask ?? null,
      type:       String(a.type),
      subtype:    a.subtype ? String(a.subtype) : null,
      balances:   { current: a.balances.current, available: a.balances.available },
    }));
    if (data.item.institution_id && !institutionId) institutionId = data.item.institution_id;
  } catch (err) {
    const info = classifyPlaidError(err);
    await releaseOrphanedItem("accounts_get");
    return apiError(502, info.userMessage, { code: info.errorCode });
  }

  // Resolve institution name if Plaid didn't give us one and the client didn't pass one.
  if (institutionId && !institutionName) {
    try {
      const { data } = await callPlaid(() =>
        client.institutionsGetById({
          institution_id: institutionId!,
          country_codes:  ["US"] as never,
        }),
      );
      institutionName = data.institution.name;
    } catch {
      // Best-effort — leave null; UI shows "Unknown bank" gracefully.
    }
  }

  // 4. Persist atomically. Before insert, check for existing accounts at
  // the same institution with the same mask — that means the user is
  // re-linking a bank they previously disconnected (Plaid issued a new
  // item_id but it's the same real-world account). Repoint those existing
  // account rows to the new plaid_item_id rather than creating duplicates.
  const existingForInstitution = institutionId
    ? await env.DB_CORE
        .prepare(
          `SELECT id, mask, plaid_account_id, plaid_item_id FROM accounts
           WHERE user_id = ? AND institution_id = ? AND mask IS NOT NULL`,
        )
        .bind(user.id, institutionId)
        .all<{ id: string; mask: string; plaid_account_id: string | null; plaid_item_id: string | null }>()
    : { results: [] as Array<{ id: string; mask: string; plaid_account_id: string | null; plaid_item_id: string | null }> };

  // Map decrypted mask → { existing accounts.id, the item it currently belongs
  // to }. Used to repoint instead of insert, and to know which old Item a
  // repoint vacates so we can revoke it if it's left empty.
  const existingByMask = new Map<string, { id: string; oldItemId: string | null }>();
  for (const a of existingForInstitution.results ?? []) {
    try {
      const decrypted = decryptAccountMask(a.mask);
      existingByMask.set(decrypted, { id: a.id, oldItemId: a.plaid_item_id });
    } catch { /* skip undecryptable rows */ }
  }

  // Hard cap on connected accounts per HOUSEHOLD. Plaid bills per connected
  // account/mo, but a household bundles multiple people on ONE subscription
  // (MAX_HOUSEHOLD_MEMBERS) — so a heavy household can drive Plaid spend past
  // the single sub's revenue. The household member ceiling (currently 2) is the
  // primary margin guard; this account cap is the secondary abuse backstop. The
  // cost-alert cron only EMAILS at >20 accounts/household; this is the hard stop
  // that actually prevents the spend. New (non-repointed) accounts are what count —
  // a re-link repoint adds no net account. Override via PLAID_MAX_HOUSEHOLD_ACCOUNTS.
  const netNewList = accounts.filter(
    (a) => !(a.mask && existingByMask.has(a.mask)),
  );
  const netNewAccounts = netNewList.length;
  if (netNewAccounts > 0) {
    // Resolve the household ONCE — shared by the connected-account cap check and
    // the cross-member duplicate check below.
    let memberIds: string[] = [user.id];
    try {
      const { getHouseholdKey, getHouseholdMembers } = await import("@/lib/household");
      const { householdId } = await getHouseholdKey(user.id, env);
      memberIds = householdId
        ? (await getHouseholdMembers(householdId, env)).map((m) => m.id)
        : [user.id];

      // Hard cap on connected accounts per HOUSEHOLD. Plaid bills per connected
      // account/mo, but a household bundles up to 6 people on ONE subscription —
      // so an adversarial or just-heavy household (6 members × several banks each)
      // can drive Plaid spend well past the single sub's revenue. The cost-alert
      // cron only EMAILS at >20 accounts/household; this is the hard stop that
      // actually prevents the spend. New (non-repointed) accounts are what count —
      // a re-link repoint adds no net account. Override via PLAID_MAX_HOUSEHOLD_ACCOUNTS.
      const ph = memberIds.map(() => "?").join(",");
      const row = await env.DB_CORE
        .prepare(
          `SELECT COUNT(*) AS n FROM accounts a
           JOIN plaid_items pi ON pi.id = a.plaid_item_id
           WHERE a.user_id IN (${ph}) AND pi.status != 'disconnected'`,
        )
        .bind(...memberIds)
        .first<{ n: number }>();
      const current = row?.n ?? 0;
      const cap = (() => {
        const raw = (env as unknown as { PLAID_MAX_HOUSEHOLD_ACCOUNTS?: string }).PLAID_MAX_HOUSEHOLD_ACCOUNTS;
        const n = raw ? Number(raw) : NaN;
        // Default 20 ≈ the per-household Plaid breakeven. At ~$0.49/account/mo
        // (0.30 base + 0.15 recurring, ~0.20 blended for the investment slice)
        // against the net revenue of a single sub ($9.99/mo Base), ~20 accounts is where a household
        // stops being profitable. The cap is an ABUSE/runaway backstop set at
        // breakeven, so the worst case is ~break-even, never a loss — the real
        // fix for large legitimate households is per-seat household pricing.
        return Number.isFinite(n) && n > 0 ? n : 20;
      })();
      if (current + netNewAccounts > cap) {
        await releaseOrphanedItem("account_cap");
        log.warn("plaid_account_cap_reached", { userId: user.id, current, netNewAccounts, cap });
        track(env, "plaid_connection_failed", {
          userId:   user.id,
          metadata: { stage: "account_cap" },
        });
        return apiError(403, "You've reached the maximum number of connected accounts for your household. Disconnect an account before adding another, or contact support.", { code: "account_cap_reached" });
      }
    } catch (err) {
      // Cap check is best-effort — a counting failure must never block a
      // legitimate link. Log and proceed.
      log.warn("plaid_account_cap_check_failed", { userId: user.id, err });
    }

    // Cross-member de-duplication. A household shares a unioned read scope, so
    // once one member connects an account every member already SEES it. If this
    // link fully duplicates a household member's existing connection (same
    // institution + mask), soft-block it: connecting again only doubles the
    // Plaid cost AND double-counts the same transactions in every household
    // aggregate (`user_id IN (members)`). The user can override with
    // `confirmDuplicate` ("Connect anyway"). Best-effort: any failure here must
    // never block a legitimate link.
    const otherMemberIds = memberIds.filter((id) => id !== user.id);
    if (institutionId && !body.data.confirmDuplicate && otherMemberIds.length > 0) {
      try {
        const ph = otherMemberIds.map(() => "?").join(",");
        const { results: memberAccounts } = await env.DB_CORE
          .prepare(
            `SELECT a.mask, a.user_id FROM accounts a
             JOIN plaid_items pi ON pi.id = a.plaid_item_id
             WHERE a.user_id IN (${ph})
               AND a.institution_id = ?
               AND a.mask IS NOT NULL
               AND pi.status != 'disconnected'`,
          )
          .bind(...otherMemberIds, institutionId)
          .all<{ mask: string; user_id: string }>();

        // mask → owning member id (first wins). Masks are non-deterministically
        // encrypted, so we decrypt in memory and compare — the same approach as
        // the within-user repoint map (`existingByMask`) above.
        const otherMemberMaskOwner = new Map<string, string>();
        for (const r of memberAccounts ?? []) {
          try {
            const decrypted = decryptAccountMask(r.mask);
            if (!otherMemberMaskOwner.has(decrypted)) otherMemberMaskOwner.set(decrypted, r.user_id);
          } catch { /* skip undecryptable rows */ }
        }

        const overlapping = netNewList.filter((a) => a.mask && otherMemberMaskOwner.has(a.mask));
        // Only block a FULL duplicate — every net-new account already exists on a
        // household member's connection. A partial overlap (member adding a
        // genuinely new account at the same bank) proceeds normally.
        if (overlapping.length > 0 && overlapping.length === netNewList.length) {
          const ownerId = otherMemberMaskOwner.get(overlapping[0]!.mask!);
          let ownerName = "Another household member";
          if (ownerId) {
            const ownerRow = await env.DB_CORE
              .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
              .bind(ownerId)
              .first<{ full_name: string | null }>();
            if (ownerRow?.full_name) ownerName = ownerRow.full_name;
          }
          await releaseOrphanedItem("household_duplicate");
          log.info("plaid_household_duplicate_blocked", {
            userId: user.id, institutionId, count: overlapping.length,
          });
          track(env, "plaid_connection_failed", {
            userId:   user.id,
            metadata: { stage: "household_duplicate" },
          });
          return apiError(
            409,
            `${ownerName} already connected ${institutionName ?? "this bank"} to your household — it's already in your shared view, so you don't need to connect it again.`,
            {
              code: "household_duplicate",
              extra: {
                duplicate: {
                  institutionName: institutionName ?? null,
                  ownerName,
                  accounts: overlapping.map((a) => ({ name: a.name, mask: a.mask })),
                },
              },
            },
          );
        }
      } catch (err) {
        log.warn("plaid_household_dedup_check_failed", { userId: user.id, err });
      }
    }
  }

  const itemRowId  = crypto.randomUUID();
  const encrypted  = encryptPlaidAccessToken(accessToken);
  let repointed = 0;
  const repointedAccountIds: string[] = [];
  // Internal ids of the prior Items whose accounts we just repointed onto the
  // new Item. After the batch we revoke any that are left with zero accounts.
  const vacatedItemIds = new Set<string>();

  const stmts: D1PreparedStatement[] = [
    env.DB_CORE
      .prepare(
        `INSERT INTO plaid_items (id, user_id, item_id, access_token_encrypted,
                                  institution_id, institution_name, status)
         VALUES (?, ?, ?, ?, ?, ?, 'active')`,
      )
      .bind(itemRowId, user.id, plaidItemId, encrypted, institutionId, institutionName),
  ];

  for (const a of accounts) {
    const decryptedMask = a.mask;
    const match = decryptedMask ? existingByMask.get(decryptedMask) : undefined;
    if (match) {
      const existingId = match.id;
      // Repoint the existing account at the new plaid_item_id + new Plaid account_id.
      repointed++;
      repointedAccountIds.push(existingId);
      if (match.oldItemId && match.oldItemId !== itemRowId) vacatedItemIds.add(match.oldItemId);
      // Plaid documents `balances.current` as nullable (some loan/investment
      // rows). Like applyAccountBalances (lib/plaid/sync.ts), a null current
      // must NOT clobber the repointed account's last-known-good
      // current_balance_cents with 0 — omit the column and only refresh
      // available + the timestamps.
      const currentIsNull = a.balances.current == null;
      stmts.push(
        env.DB_CORE
          .prepare(
            // is_manual = 0: a re-linked account may have been DETACHED to a
            // frozen manual account by a prior Account-Select removal
            // (reconcile-accounts). Re-pointing it at a live Plaid account
            // must also clear is_manual so the sync path resumes touching it.
            `UPDATE accounts SET
               plaid_item_id           = ?,
               plaid_account_id        = ?,
               is_manual               = 0,
               ${currentIsNull ? "" : "current_balance_cents   = ?,"}
               available_balance_cents = ?,
               balance_updated_at      = ?,
               tax_treatment           = COALESCE(tax_treatment, ?),
               updated_at              = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE id = ? AND user_id = ?`,
          )
          .bind(
            ...[
              itemRowId,
              a.account_id,
              ...(currentIsNull ? [] : [Math.round((a.balances.current as number) * 100)]),
              a.balances.available != null ? Math.round(a.balances.available * 100) : null,
              new Date().toISOString(),
              PLAID_SUBTYPE_TO_TAX(a.subtype),
              existingId,
              user.id,
            ],
          ),
      );
    } else {
      stmts.push(
        env.DB_CORE
          .prepare(
            `INSERT INTO accounts (id, user_id, name, mask, type, subtype,
                                   institution_name, institution_id,
                                   current_balance_cents, available_balance_cents,
                                   is_manual, plaid_account_id, plaid_item_id,
                                   balance_updated_at, tax_treatment)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
          )
          .bind(
            crypto.randomUUID(), user.id, a.name,
            a.mask ? encryptAccountMask(a.mask) : null,
            PLAID_TYPE_TO_DB(a.type), PLAID_SUBTYPE_TO_DB(a.subtype),
            institutionName, institutionId,
            // Brand-new row: there is no last-known-good to preserve and the
            // column is NOT NULL, so a null Plaid `current` can only seed the
            // 0 default; the first sync that reports a real value replaces it
            // (applyAccountBalances skips the column only on null).
            Math.round((a.balances.current ?? 0) * 100),
            a.balances.available != null ? Math.round(a.balances.available * 100) : null,
            a.account_id, itemRowId, new Date().toISOString(),
            PLAID_SUBTYPE_TO_TAX(a.subtype),
          ),
      );
    }
  }
  try {
    await env.DB_CORE.batch(stmts);
  } catch (err) {
    // Persisting the Item failed — release it at Plaid so it doesn't orphan.
    await releaseOrphanedItem("persist_batch");
    log.error("exchange_persist_failed", { plaidItemId, err });
    track(env, "plaid_connection_failed", {
      userId:   user.id,
      metadata: { stage: "persist" },
    });
    const { APP_ERRORS } = await import("@/lib/errors/messages");
    return apiError(500, APP_ERRORS.bankSaveFailed);
  }
  // New/repointed account rows just landed — bust the 10-min accounts-lite KV
  // cache so the filter dropdowns + transaction hydration see them immediately
  // (the user navigates straight to the dashboard after Link). Covers both the
  // INSERT and the repoint UPDATE paths above.
  await invalidateAccountsForUser(user.id, env);
  if (repointed > 0) {
    log.info("relink_repointed_accounts", { repointed, itemRowId });
    // The repointed accounts were previously synced by the now-removed Item.
    // Its recurring streams are orphaned (item-scoped stream_ids that Plaid
    // will never refresh or TOMBSTONE) and the new Item's recurring sync emits
    // a fresh set — leaving the stale ones live would duplicate every bill /
    // subscription. Drop them; the new sync repopulates cleanly. Best-effort.
    try {
      const { deleteRecurringStreamsForAccounts } = await import("@/lib/plaid/recurring");
      const removed = await deleteRecurringStreamsForAccounts(user.id, repointedAccountIds, env);
      const { invalidateRecurringCaches } = await import("@/lib/recurring");
      await invalidateRecurringCaches(user.id, env);
      if (removed > 0) log.info("relink_streams_cleared", { removed, itemRowId });
    } catch (err) {
      log.warn("relink_stream_cleanup_failed", { itemRowId, err });
    }

    // The prior Item(s) those accounts belonged to may now be zero-account
    // husks: live Plaid Items we still get billed for (per connected account)
    // and that keep firing webhooks which can only dead-letter. Revoke any that
    // the repoint FULLY vacated — never one that still owns accounts (a
    // partial-overlap re-link). Without this, a user who retries Link several
    // times accumulates one zombie Item per attempt (the 2026-06-22 leak:
    // admin counted 7 active Items, the user saw 3 accounts on the only Item
    // that kept them). Best-effort: a revoke failure leaves the husk for the
    // admin orphaned-items sweep, it never blocks the successful link.
    const vacatedCandidates = [...vacatedItemIds];
    if (vacatedCandidates.length > 0) {
      try {
        const placeholders = vacatedCandidates.map(() => "?").join(",");
        const { results: empties } = await env.DB_CORE
          .prepare(
            `SELECT pi.id FROM plaid_items pi
             WHERE pi.user_id = ? AND pi.status != 'disconnected'
               AND pi.id IN (${placeholders})
               AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.plaid_item_id = pi.id)`,
          )
          .bind(user.id, ...vacatedCandidates)
          .all<{ id: string }>();
        const toRevoke = (empties ?? []).map((r) => r.id);
        if (toRevoke.length > 0) {
          const { revokePlaidItemsByInternalIds } = await import("@/lib/plaid/revoke");
          const summary = await revokePlaidItemsByInternalIds(user.id, toRevoke, "relink_superseded");
          log.info("relink_vacated_items_revoked", { itemRowId, count: toRevoke.length, ...summary });
        }
      } catch (err) {
        log.warn("relink_vacated_item_revoke_failed", { itemRowId, err });
      }
    }
  }

  // 5. Initial transactions sync. triggerInitialSync starts the durable
  // PlaidOnboardingWorkflow (the default), falling back to the PLAID_QUEUE
  // message when the workflow binding isn't deployed in this env, or if
  // create() fails. Either way the consumer runs lib/plaid/sync with its own
  // env and writes into compound-ledger — no cron, no D1 bridge.
  await triggerInitialSync(env, plaidItemId, user.id);

  void auditAction({
    userId:       user.id,
    action:       "plaid.connect",
    resourceType: "plaid_item",
    resourceId:   itemRowId,
    success:      true,
    metadata:     { institution_id: institutionId, account_count: accounts.length },
  });

  track(env, "plaid_connected", {
    userId: user.id,
    value:  accounts.length,
    metadata: {
      institution_id:   institutionId ?? "",
      institution_name: institutionName ?? "",
    },
  });

  // Activation funnel: a first bank link that lands while onboarding is still
  // open counts as the funnel's "plaid connected" step. One indexed read.
  try {
    const ob = await env.DB_CORE
      .prepare("SELECT onboarding_completed_at FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ onboarding_completed_at: string | null }>();
    if (ob && !ob.onboarding_completed_at) {
      track(env, "onboarding_plaid_connected", { userId: user.id });
    }
  } catch { /* funnel event is best-effort */ }

  // Confirmation email — fire-and-forget so a Resend outage doesn't block
  // the user's return to the accounts page.
  if (user.email && institutionName) {
    const { sendBankConnectionSuccessEmail } = await import("@/lib/email");
    void sendBankConnectionSuccessEmail({
      email:           user.email,
      institutionName,
      accountCount:    accounts.length,
      itemId:          plaidItemId,
    }).catch((err) => {
      log.error("connection_success_email_failed", { err });
    });
  }

  return NextResponse.json({
    itemId:       itemRowId,
    accountCount: accounts.length,
    institutionName,
  });
}
