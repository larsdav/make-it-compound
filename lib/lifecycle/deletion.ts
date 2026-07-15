/**
 * Account-deletion lifecycle helpers.
 *
 *   • scheduleDeletion(userId)  — mark grace window + revoke sessions + email
 *   • cancelDeletion(userId)    — clear grace fields if still within window
 *   • hardDeleteUser(userId)    — sequential wrapper (admin tooling)
 *   • Step functions exported individually so the AccountDeletionWorkflow
 *     can drive each phase as a durable step.
 *
 * Every step is idempotent: missing rows / sessions / Plaid items are not
 * errors. The Workflow relies on this to retry safely after partial failure.
 */

import type { KVNamespace, R2Bucket } from "@cloudflare/workers-types";
import { createAdminClient } from "@/lib/auth/admin";
import { ledgerForUser } from "@/lib/db/ledger";
import { getEnvAsync } from "@/lib/cf-context";
import { revokeAllUserPlaidItems } from "@/lib/plaid/revoke";
import { getBillingProvider } from "@/lib/billing";
import { sendDeletionScheduledEmail, sendDeletionCompletedEmail } from "@/lib/email";
import { auditAction } from "@/lib/audit";
import { invalidateProfileCache, invalidateGateCache } from "@/lib/subscription";
import { invalidateHouseholdScopeCache } from "@/lib/household";
import { DELETION_GRACE_PERIOD_MS } from "@/schemas/domain/lifecycle";
import { explicitD1Deletions, predicateClause } from "./user-data-registry";
import { logger } from "@/lib/log";

const log = logger.child({ module: "lifecycle.deletion" });

// ── scheduleDeletion ─────────────────────────────────────────────────────────

export interface ScheduleDeletionResult {
  ok:               boolean;
  scheduledAt:      string;
  alreadyScheduled: boolean;
}

export async function scheduleDeletion(
  userId: string,
  email: string,
  opts?: { callerJwt?: string | null },
): Promise<ScheduleDeletionResult> {
  const env = await getEnvAsync();
  const admin = createAdminClient();

  const existing = await env.DB_CORE
    .prepare("SELECT deletion_scheduled_at, preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ deletion_scheduled_at: string | null; preferred_timezone: string | null }>();

  if (existing?.deletion_scheduled_at && new Date(existing.deletion_scheduled_at).getTime() > Date.now()) {
    return { ok: true, scheduledAt: existing.deletion_scheduled_at, alreadyScheduled: true };
  }

  const now = new Date();
  const scheduledAt = new Date(now.getTime() + DELETION_GRACE_PERIOD_MS).toISOString();

  try {
    await env.DB_CORE
      .prepare(
        `UPDATE profiles SET
           deletion_requested_at = ?,
           deletion_scheduled_at = ?,
           updated_at            = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?`,
      )
      .bind(now.toISOString(), scheduledAt, userId)
      .run();
  } catch (err) {
    throw new Error(`scheduleDeletion update failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Bust the cached profile so the middleware deletion gate sees the new
  // deletion_scheduled_at on the next request rather than up to 30s later.
  await invalidateProfileCache(env.KV_CACHE, userId);

  // Revoke every session (all devices) now that deletion is scheduled. The
  // /logout endpoint is keyed off a JWT — admin.signOut's first parameter is
  // an access token, NOT a user id (the old signOut(userId) call 401'd
  // silently). The delete route passes the caller's token; without one
  // (admin tooling) the middleware deletion gate is the lockout and the
  // final hard-delete's deleteUser destroys the sessions.
  if (opts?.callerJwt) {
    const { error } = await admin.auth.admin.signOut(opts.callerJwt, "global");
    if (error) log.warn("sign_out_failed_during_schedule", { err: error, userId });
  } else {
    log.warn("schedule_deletion_no_caller_jwt", { userId });
  }

  void auditAction({
    userId,
    action:       "account_deletion.scheduled",
    resourceType: "user",
    resourceId:   userId,
    success:      true,
    metadata:     { scheduled_at: scheduledAt },
  });

  void sendDeletionScheduledEmail(email, scheduledAt, existing?.preferred_timezone ?? "UTC").catch((err) => {
    log.error("confirmation_email_failed", { err });
  });

  return { ok: true, scheduledAt, alreadyScheduled: false };
}

// ── cancelDeletion ───────────────────────────────────────────────────────────

export interface CancelDeletionResult {
  ok:     boolean;
  reason?: "not_scheduled" | "grace_period_expired";
}

export async function cancelDeletion(userId: string): Promise<CancelDeletionResult> {
  const env = await getEnvAsync();

  const existing = await env.DB_CORE
    .prepare("SELECT deletion_scheduled_at FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ deletion_scheduled_at: string | null }>();

  if (!existing?.deletion_scheduled_at) {
    return { ok: false, reason: "not_scheduled" };
  }
  if (new Date(existing.deletion_scheduled_at).getTime() <= Date.now()) {
    return { ok: false, reason: "grace_period_expired" };
  }

  try {
    await env.DB_CORE
      .prepare(
        `UPDATE profiles SET
           deletion_requested_at = NULL,
           deletion_scheduled_at = NULL,
           updated_at            = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?`,
      )
      .bind(userId)
      .run();
  } catch (err) {
    throw new Error(`cancelDeletion update failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Bust the cached profile so the user isn't bounced to the deletion-
  // scheduled page for up to 30s after cancelling.
  await invalidateProfileCache(env.KV_CACHE, userId);

  void auditAction({
    userId,
    action:       "account_deletion.canceled",
    resourceType: "user",
    resourceId:   userId,
    success:      true,
  });

  return { ok: true };
}

// ── Deletion tombstones ──────────────────────────────────────────────────────
//
// WHY: `findDueDeletions` selects from `profiles`, but the profiles row is
// erased by the delete-d1 step — which runs BEFORE delete-auth and
// remove-marketing. If either of those later steps exhausted its workflow
// retries, the hourly drain could never re-dispatch the user (no profiles row
// left to find) and the Supabase auth identity persisted forever: the user
// could magic-link back into a ghost account with all their data gone.
//
// FIX: a durable KV tombstone (`deletion-pending:<userId>`, no TTL, written
// with a MUST-succeed put) is stamped at the very top of deleteUserD1Rows,
// before the first destructive statement, and cleared only after
// deleteAuthUserAndAudit confirms the auth identity is gone (remove-marketing
// always precedes delete-auth in both the workflow order and hardDeleteUser,
// so a cleared tombstone implies both completed). findDueDeletions lists the
// prefix and re-dispatches any STALE tombstone (older than
// STALE_DELETION_TOMBSTONE_MS — a healthy workflow finishes its remaining
// steps within minutes), so an errored instance is retried on the next drain
// tick; every deletion step is idempotent, so the re-run converges. A
// re-dispatched user whose auth identity turns out to already be deleted has
// the lingering tombstone cleared by lookupAuthUserForDeletion.
//
// The tombstone also carries the pre-wipe sponsored-seat snapshot — see
// "Coach sponsored-seat grace preservation" below.

export const DELETION_TOMBSTONE_PREFIX = "deletion-pending:";

/** Tombstones older than this are treated as errored deletions: the hourly
 *  drain re-dispatches them and raises a Sentry alert (via log.error). Fresh
 *  tombstones belong to a workflow that is still running — re-dispatching
 *  those could double-run a healthy instance across the per-day instance-id
 *  boundary, so they're skipped until they age past this window. */
const STALE_DELETION_TOMBSTONE_MS = 60 * 60 * 1000; // 1h

/** Snapshot of one active sponsored seat, captured before the D1 wipe. */
interface SponsoredSeatSnapshot {
  id:           string;
  clientUserId: string;
  startedAt:    string;
  endedAt:      string;
}

export interface DeletionTombstone {
  userId:    string;
  createdAt: string;
  /** Steps not yet durably completed when the tombstone was written. Purely
   *  diagnostic — the re-dispatched workflow re-runs everything idempotently. */
  remainingSteps: string[];
  /** Active sponsored seats captured before the wipe (coach accounts only);
   *  re-created as lapsed grace-marker rows after the FK cascade. */
  sponsoredSeats?: SponsoredSeatSnapshot[];
}

const deletionTombstoneKey = (userId: string) => `${DELETION_TOMBSTONE_PREFIX}${userId}`;

async function readDeletionTombstone(kv: KVNamespace, userId: string): Promise<DeletionTombstone | null> {
  try {
    const raw = await kv.get(deletionTombstoneKey(userId));
    return raw ? (JSON.parse(raw) as DeletionTombstone) : null;
  } catch {
    return null;
  }
}

/**
 * Write (or merge-update) the tombstone. THROWS on KV failure — the D1 wipe
 * must never start without the recovery marker in place. Merge semantics:
 * the FIRST write's createdAt and sponsored-seat snapshot win (on a retry
 * after the cascade already removed the seat rows, a fresh capture is empty
 * — the snapshot taken while the rows still existed is the truth).
 */
async function upsertDeletionTombstone(
  kv:             KVNamespace,
  userId:         string,
  sponsoredSeats: SponsoredSeatSnapshot[],
): Promise<DeletionTombstone> {
  const existing = await readDeletionTombstone(kv, userId);
  const tombstone: DeletionTombstone = {
    userId,
    createdAt:      existing?.createdAt ?? new Date().toISOString(),
    remainingSteps: ["delete-d1", "remove-marketing", "delete-auth", "send-email"],
    sponsoredSeats: existing?.sponsoredSeats?.length ? existing.sponsoredSeats : sponsoredSeats,
  };
  try {
    await kv.put(deletionTombstoneKey(userId), JSON.stringify(tombstone), {
      // createdAt mirrored into list metadata so findDueDeletions can spot
      // stale tombstones from a bare list() without a per-key GET. No TTL —
      // the marker must outlive any outage; only delete-auth clears it.
      metadata: { createdAt: tombstone.createdAt },
    });
  } catch (err) {
    throw new Error(
      `deletion tombstone write failed for ${userId}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return tombstone;
}

/** Best-effort clear. A failed clear self-heals: the stale tombstone is
 *  re-dispatched by the drain and lookupAuthUserForDeletion clears it once
 *  it sees the auth identity is gone. */
async function clearDeletionTombstone(kv: KVNamespace, userId: string): Promise<void> {
  try {
    await kv.delete(deletionTombstoneKey(userId));
  } catch (err) {
    log.error("deletion_tombstone_clear_failed", { userId, err });
  }
}

// ── Deletion step functions ──────────────────────────────────────────────────
//
// Each function below corresponds to one durable step in
// AccountDeletionWorkflow. They are exported so the workflow's per-step
// dispatch endpoint (/api/internal/account-deletion/step) can call them
// individually, and so the sequential hardDeleteUser() wrapper can reuse
// them.
//
// CONTRACT: every step is idempotent and safe to call N times. The wrapper
// + the workflow both rely on this for retry semantics.

export interface LookupResult {
  exists: boolean;
  email:  string | null;
}

/** Step 1: look up auth user. Read-only — except that a missing auth user
 *  means the deletion previously completed, so any lingering tombstone (e.g.
 *  the original run's clear failed, or the workflow died between delete-auth
 *  and its own bookkeeping) is dropped here to stop the hourly drain from
 *  re-dispatching a finished deletion forever. */
export async function lookupAuthUserForDeletion(userId: string): Promise<LookupResult> {
  const admin = createAdminClient();
  const { data } = await admin.auth.admin.getUserById(userId);
  if (!data?.user) {
    const env = await getEnvAsync();
    await clearDeletionTombstone(env.KV_CACHE, userId);
    return { exists: false, email: null };
  }
  return { exists: true, email: data.user.email ?? null };
}

/** Step 2: revoke every Plaid item. Idempotent — already-disconnected items skipped. */
export async function revokePlaidForUser(userId: string): Promise<{ revoked: number; failed: number }> {
  const r = await revokeAllUserPlaidItems(userId, "account_deletion");
  return { revoked: r.revoked, failed: r.failed };
}

/**
 * Step 2b: cancel any live processor subscription IMMEDIATELY, BEFORE the local
 * `billing_subscription_ref` is wiped by deleteUserD1Rows.
 *
 * WHY THIS EXISTS: account deletion previously revoked Plaid and wiped the
 * `subscriptions` row but never told the billing processor to stop charging.
 * The processor kept billing the card; re-signing up then created a SECOND live
 * subscription — the user saw a double bill (2026-06-17 incident). Cancellation
 * MUST happen here, while we still hold the ref, and immediately (the user is
 * being hard-deleted — there is no period-end grace to honor).
 *
 * The user may hold a consumer sub (`subscriptions.user_id`) AND a coach sub
 * (`coach_subscriptions.coach_id` = the same id), so both are cancelled.
 *
 * Idempotency / failure policy (mirrors revokePlaidForUser):
 *   • No ref (no sub, already-cancelled, or pre-launch with billing unconfigured)
 *     → nothing to do.
 *   • Provider cancel is itself idempotent (already-cancelled / 404 → no-op).
 *   • A genuine processor failure on a live ref THROWS so the workflow step
 *     retries and never proceeds to wipe the ref while the processor still bills.
 *   • If billing is entirely unconfigured (getBillingProvider throws) yet a ref
 *     exists, we log loudly and skip rather than permanently brick the deletion
 *     — a configured prod always has the provider; this guards pre-launch/dev.
 */
export async function cancelBillingForUser(userId: string): Promise<{ cancelled: number; skipped: number }> {
  const env = await getEnvAsync();

  const [consumer, coach] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT billing_subscription_ref FROM subscriptions WHERE user_id = ? AND status != 'cancelled' LIMIT 1")
      .bind(userId)
      .first<{ billing_subscription_ref: string | null }>(),
    env.DB_CORE
      .prepare("SELECT billing_subscription_ref FROM coach_subscriptions WHERE coach_id = ? AND status != 'cancelled' LIMIT 1")
      .bind(userId)
      .first<{ billing_subscription_ref: string | null }>(),
  ]);

  const refs = [consumer?.billing_subscription_ref, coach?.billing_subscription_ref].filter(
    (r): r is string => typeof r === "string" && r.length > 0,
  );
  if (refs.length === 0) return { cancelled: 0, skipped: 0 };

  let provider: ReturnType<typeof getBillingProvider>;
  try {
    provider = getBillingProvider();
  } catch (err) {
    // Billing not configured but a ref exists — don't brick deletion. Loud log
    // so ops can cancel the orphaned subscription by hand.
    log.error("cancel_billing_provider_unconfigured", { userId, refs, err });
    return { cancelled: 0, skipped: refs.length };
  }

  let cancelled = 0;
  for (const ref of refs) {
    await provider.cancelImmediately(ref);
    cancelled++;
  }
  log.info("cancel_billing_done", { userId, cancelled });
  return { cancelled, skipped: 0 };
}

// Vectorize delete chunking lives in deleteTransactionEmbeddings itself
// (lib/ai/embeddings.ts, ≤100 ids/call — Vectorize's hard cap, error 40007).

/**
 * Step 3: purge the user's transaction embeddings from Vectorize.
 *
 * lib/ai/embeddings.ts upserts one vector per transaction (id = the ledger
 * transactions.id) with userId/merchant/category/amount metadata — financial
 * PII that would otherwise survive account deletion (Vectorize has no
 * cascade and no delete-by-metadata-filter). The transaction ids are the
 * only handle, so they MUST be collected while the ledger rows still exist:
 * both the workflow (delete-embeddings step) and hardDeleteUser order this
 * step BEFORE delete-d1.
 *
 * Best-effort by contract: a Vectorize (or ledger-read) failure logs loudly
 * (log.error → Sentry) and returns rather than aborting the deletion — the
 * vectors carry spend metadata, not credentials, and blocking the whole
 * erasure on an index hiccup would be the worse privacy outcome.
 *
 * Known residue (pre-existing, documented): vectors whose ledger rows were
 * already moved to the R2 cold archive (>24 months) are not reachable from
 * this id scan. The R2 archive objects themselves are erased by delete-r2.
 */
export async function deleteUserVectorizeEmbeddings(userId: string): Promise<{ count: number }> {
  try {
    const env = await getEnvAsync();
    const ledger = ledgerForUser(userId, env);

    // Keyset-paginate the id scan so a years-deep ledger can't blow a single
    // query's row limit.
    const ids: string[] = [];
    let after = "";
    for (;;) {
      const { results } = await ledger
        .prepare(
          "SELECT id FROM transactions WHERE user_id = ? AND id > ? ORDER BY id LIMIT 1000",
        )
        .bind(userId, after)
        .all<{ id: string }>();
      const batch = (results ?? []).map((r) => r.id);
      if (batch.length === 0) break;
      ids.push(...batch);
      after = batch[batch.length - 1]!;
      if (batch.length < 1000) break;
    }
    // Rows already aged out to the R2 cold archive are gone from the ledger,
    // so the scan above can't see them — but their vectors may still exist
    // (the archive cron only started purging vectors on 2026-07-01). Pull the
    // archived ids from the user's archive objects too, best-effort inside
    // the same try (an R2 hiccup falls through to the outer catch and never
    // blocks deletion; the live-row ids were the critical set).
    try {
      const { loadAllArchivedTransactions } = await import("@/lib/lifecycle/data-export");
      const archived = await loadAllArchivedTransactions(
        env as unknown as import("@/lib/r2-private").R2SplitEnv,
        userId,
      );
      for (const row of archived) {
        if (typeof row.id === "string" && row.id.length > 0) ids.push(row.id);
      }
    } catch (err) {
      log.warn("vectorize_archived_id_scan_failed", { userId, err });
    }

    if (ids.length === 0) return { count: 0 };

    const { deleteTransactionEmbeddings } = await import("@/lib/ai/embeddings");
    await deleteTransactionEmbeddings(ids, env);
    log.info("vectorize_embeddings_deleted", { userId, count: ids.length });
    return { count: ids.length };
  } catch (err) {
    log.error("vectorize_purge_failed", { userId, err });
    return { count: 0 };
  }
}

/** Step 4: sign out every session. Idempotent.
 *
 *  Honest no-op (2026-07-01): gotrue can only revoke sessions by JWT
 *  (admin.signOut's first parameter is an access token), and by this point in
 *  the erase there is no caller JWT — the old signOut(userId) call here always
 *  401'd silently. Real lockout comes from (a) the middleware deletion gate,
 *  live since scheduleDeletion, and (b) deleteAuthUserAndAudit in the final
 *  step, which destroys the auth user and every session/refresh token with
 *  it. The step stays in the workflow so its shape (and step journal) is
 *  unchanged. */
export async function signOutUserSessions(userId: string): Promise<void> {
  log.info("sign_out_step_skipped_no_jwt", { userId });
}

/**
 * Free every OTHER member of a household this user OWNS, nulling their
 * household_id back to a solo scope. MUST run before the owner's profiles row
 * is deleted: households.owner_id is FK ON DELETE CASCADE on profiles(id), so
 * deleting the owner's profile also deletes the households row — but
 * profiles.household_id has NO FK (app-enforced), so a partner would be left
 * pointing at a now-deleted household, silently degrading them to solo scope
 * (wrong budget/transaction/category scoping) with no error. No-op when the
 * deleted user owns no household (a plain member's deletion leaves the owner
 * and household intact). Returns the freed partner ids. Idempotent.
 */
export async function releaseHouseholdPartners(
  userId: string,
  env:    Awaited<ReturnType<typeof getEnvAsync>>,
): Promise<string[]> {
  const partners = await env.DB_CORE
    .prepare(
      `SELECT id FROM profiles
        WHERE id != ?
          AND household_id IN (SELECT id FROM households WHERE owner_id = ?)`,
    )
    .bind(userId, userId)
    .all<{ id: string }>();
  const partnerIds = (partners.results ?? []).map((r) => r.id);
  if (partnerIds.length === 0) return [];

  await env.DB_CORE
    .prepare(
      `UPDATE profiles SET household_id = NULL, household_role = 'member'
        WHERE id != ?
          AND household_id IN (SELECT id FROM households WHERE owner_id = ?)`,
    )
    .bind(userId, userId)
    .run();

  // Make the downgrade visible immediately instead of after the cached scope /
  // profile / gate TTLs (a freed partner would otherwise keep resolving the old
  // shared scope, and the now-removed sponsor bundling, for up to 5 minutes).
  await invalidateHouseholdScopeCache(partnerIds, env).catch(() => {});
  await Promise.all(
    partnerIds.flatMap((id) => [
      invalidateProfileCache(env.KV_CACHE, id).catch(() => {}),
      invalidateGateCache(env.KV_CACHE, id).catch(() => {}),
    ]),
  );
  log.info("household_partners_released", { ownerId: userId, partnerIds });
  return partnerIds;
}

// ── Coach sponsored-seat grace preservation ──────────────────────────────────
//
// sponsored_seats.coach_id is `NOT NULL REFERENCES profiles(id) ON DELETE
// CASCADE` (migration 0100), so deleting a sponsoring coach's profiles row
// physically removes every seat row — including active ones — which would
// instantly strand the sponsored clients: no 14-day grace (sponsorshipCovers
// needs status+ended_at), no /app/sponsorship-ended routing (the middleware
// derives isSponsoredClient from the row's existence), and no gate-cache bust
// (clients would coast on a stale allow for up to 5 min, then hard-drop).
//
// Fix, within the existing schema (the FK can't be nulled and migrations are
// frozen for this change):
//   1. CAPTURE the coach's active seats before anything is touched, into the
//      deletion tombstone (so a retry after the cascade still has them).
//   2. LAPSE them (status='lapsed', ended_at stamped — mirrors
//      lapseSponsorshipsForCoach in lib/coach/sponsorship.ts, minus the
//      processor sync: cancel-billing already tore the coach sub down) and
//      bust each client's gate cache, honoring the sponsorship invariants.
//   3. After the cascade, RE-CREATE one lapsed grace-marker row per covered
//      client, anchored on the client's own profiles row (coach_id =
//      client_user_id — the only FK-satisfiable parent left; the read paths
//      LEFT JOIN coach_profiles, so a marker renders as "your coach" with a
//      null name). The marker preserves the original seat id + started_at
//      and carries the stamped ended_at, so sponsorshipCovers grants the
//      full 14-day grace and the post-grace redirect still lands on
//      /app/sponsorship-ended. Alternatives rejected: long-TTL KV gate
//      snapshots are erased by any unrelated invalidateGateCache (household
//      webhook busts would silently strand a client mid-grace) and freeze
//      plan_tier; nulling the FK needs a migration.

async function captureActiveSponsoredSeats(
  userId: string,
  env:    Awaited<ReturnType<typeof getEnvAsync>>,
): Promise<SponsoredSeatSnapshot[]> {
  const endedAt = new Date().toISOString();
  const { results } = await env.DB_CORE
    .prepare(
      "SELECT id, client_user_id, started_at FROM sponsored_seats WHERE coach_id = ? AND status = 'active'",
    )
    .bind(userId)
    .all<{ id: string; client_user_id: string; started_at: string }>();
  return (results ?? []).map((r) => ({
    id:           r.id,
    clientUserId: r.client_user_id,
    startedAt:    r.started_at,
    endedAt,
  }));
}

/** Lapse (never delete) the deleted coach's active seats + bust each client's
 *  gate cache. Idempotent: a retry finds no active rows and no-ops. */
async function lapseSponsoredSeatsForDeletedCoach(
  coachId: string,
  seats:   SponsoredSeatSnapshot[],
  env:     Awaited<ReturnType<typeof getEnvAsync>>,
): Promise<void> {
  if (seats.length === 0) return;
  const endedAt = seats[0]!.endedAt;
  await env.DB_CORE
    .prepare(
      `UPDATE sponsored_seats
          SET status = 'lapsed',
              ended_at = ?,
              updated_at = ?
        WHERE coach_id = ? AND status = 'active'`,
    )
    .bind(endedAt, endedAt, coachId)
    .run();

  // Sponsorship invariant: every seat status change busts the client's gate
  // cache immediately (invalidateSponsoredClientGates would read the now-
  // non-active rows and find nothing, so bust from the captured snapshot).
  await Promise.all(seats.map((s) => invalidateGateCache(env.KV_CACHE, s.clientUserId).catch(() => {})));

  void auditAction({
    userId:       coachId,
    action:       "coach.seats_lapsed",
    resourceType: "sponsored_seat",
    resourceId:   coachId,
    success:      true,
    metadata:     { count: seats.length, reason: "account_deletion", clientUserIds: seats.map((s) => s.clientUserId) },
  });
  log.info("sponsorships_lapsed_for_deletion", { coachId, count: seats.length });
}

/** Re-create the grace-marker rows after the profiles cascade removed the
 *  originals. INSERT OR IGNORE keyed on the original seat id makes retries
 *  converge; the WHERE EXISTS guard skips clients deleted in the meantime
 *  (their FK target is gone — and so is their need for grace). */
async function restoreSponsorshipGraceMarkers(
  seats: SponsoredSeatSnapshot[],
  env:   Awaited<ReturnType<typeof getEnvAsync>>,
): Promise<void> {
  if (seats.length === 0) return;
  for (const seat of seats) {
    await env.DB_CORE
      .prepare(
        `INSERT OR IGNORE INTO sponsored_seats (id, coach_id, client_user_id, status, started_at, ended_at)
         SELECT ?, ?, ?, 'lapsed', ?, ?
          WHERE EXISTS (SELECT 1 FROM profiles WHERE id = ?)`,
      )
      .bind(seat.id, seat.clientUserId, seat.clientUserId, seat.startedAt, seat.endedAt, seat.clientUserId)
      .run();
  }
  // Bust again AFTER the markers exist: a client request racing the wipe may
  // have cached a "no seat row" gate between the lapse-bust and this point.
  await Promise.all(seats.map((s) => invalidateGateCache(env.KV_CACHE, s.clientUserId).catch(() => {})));
  log.info("sponsorship_grace_markers_restored", { count: seats.length });
}

/** Step 5: delete user-owned rows across D1 dbs. compound-core cascade does the bulk.
 *
 *  Throws on any per-DB failure so the calling Workflow step's retry kicks in.
 *  A previous version used Promise.allSettled + a swallowing try/catch, which
 *  let the workflow proceed to delete the Supabase auth user while ledger /
 *  sessions rows were still present — silent data leak with no audit trail.
 */
export async function deleteUserD1Rows(userId: string): Promise<void> {
  const env = await getEnvAsync();

  // Sponsored-seat grace (1/2): capture the coach's active seats while the
  // rows still exist, then lapse them (grace stamp + gate busts) — see the
  // "Coach sponsored-seat grace preservation" block above. No-op for the
  // overwhelming non-coach majority (one indexed read).
  const freshSeats = await captureActiveSponsoredSeats(userId, env);

  // Sponsored-CLIENT deletion (2026-07-01 follow-up): if this user was being
  // sponsored, their seat row is about to cascade away with the wipe — capture
  // the sponsoring coach ids now so seat OVERAGE can be re-synced afterwards.
  // Without this the coach kept paying overage for a vanished client until the
  // next sponsor/revoke event happened to reconcile it.
  const sponsoringCoachIds = (
    (await env.DB_CORE
      .prepare("SELECT DISTINCT coach_id FROM sponsored_seats WHERE client_user_id = ? AND status = 'active'")
      .bind(userId)
      .all<{ coach_id: string }>()).results ?? []
  ).map((r) => r.coach_id).filter((id) => id !== userId); // self-seat rows are the coach path above

  // Durable recovery tombstone BEFORE the first destructive statement. If
  // this KV put fails, the whole step fails (and retries) — the wipe must
  // never run without the marker that lets the hourly drain finish the
  // delete-auth/remove-marketing steps after a partial failure.
  const tombstone = await upsertDeletionTombstone(env.KV_CACHE, userId, freshSeats);

  await lapseSponsoredSeatsForDeletedCoach(userId, freshSeats, env);

  // Household integrity FIRST — before the profiles DELETE below cascades the
  // owned households row away (see releaseHouseholdPartners). Runs sequentially
  // ahead of the concurrent wipe batch so the households row still exists when
  // the partner null-out reads it.
  await releaseHouseholdPartners(userId, env);
  // compound-core: a single DELETE FROM profiles cascades to every owned core
  // table (FK ON DELETE CASCADE, enforced by D1). The NON-core databases
  // (compound-ledger/-sessions/-notifs) have NO cross-DB cascade, so every
  // user-keyed table there must be wiped explicitly — sourced from the
  // user-data registry (lib/lifecycle/user-data-registry.ts), the single source
  // of truth that __tests__/lib/lifecycle/user-data-registry.test.ts checks
  // against the SQL schema so a new non-core table can't be forgotten here.
  // R2 objects + the Resend marketing contact are erased by their own steps
  // (deleteUserR2Objects / removeMarketingContactForUser). (device_tokens lives
  // in compound-core with an FK ON DELETE CASCADE on profiles, so the cascade
  // wipes it; transactions_fts self-cleans via the transactions AFTER DELETE
  // trigger.)
  const ledger = ledgerForUser(userId, env);
  const dbForStore = (store: "ledger" | "sessions" | "notifs") =>
    store === "ledger" ? ledger : store === "sessions" ? env.DB_SESSIONS : env.DB_NOTIFS;

  const ops: Array<{ label: string; run: () => Promise<unknown> }> = [
    { label: "core.profiles", run: () => env.DB_CORE.prepare("DELETE FROM profiles WHERE id = ?").bind(userId).run() },
    ...explicitD1Deletions().map((loc) => {
      const db = dbForStore(loc.store);
      const { where, binds } = predicateClause(loc.predicate, userId);
      return {
        label: `${loc.store}.${loc.name}`,
        run: () => db.prepare(`DELETE FROM ${loc.name} WHERE ${where}`).bind(...binds).run(),
      };
    }),
  ];

  const results = await Promise.allSettled(ops.map((o) => o.run()));
  const failures = results
    .map((r, i) => ({ r, label: ops[i]!.label }))
    .filter((x): x is { r: PromiseRejectedResult; label: string } => x.r.status === "rejected");

  if (failures.length > 0) {
    const summary = failures
      .map(({ label, r }) => `${label}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`)
      .join("; ");
    log.error("d1_wipe_failed", { summary });
    throw new Error(`deleteUserD1Rows failed: ${summary}`);
  }

  // Sponsored-seat grace (2/2): the profiles cascade just removed the coach's
  // seat rows — re-create the lapsed grace markers for the clients captured in
  // the tombstone (the tombstone snapshot, not freshSeats: on a retry after a
  // partial wipe the fresh capture is empty while the tombstone still holds
  // the pre-wipe truth). Throws on D1 failure so the step retries.
  await restoreSponsorshipGraceMarkers(tombstone.sponsoredSeats ?? [], env);

  // Re-sync each sponsoring coach's seat overage now that this client's seat
  // row is gone (their billable active-seat count just dropped). Best-effort,
  // mirroring the revoke flow's stance: a processor failure costs the COACH a
  // cycle of overage, never blocks the deletion. Dynamic import — sponsorship
  // pulls the billing provider in, which most deletions never need.
  if (sponsoringCoachIds.length > 0) {
    try {
      const { syncSeatOverage } = await import("@/lib/coach/sponsorship");
      for (const coachId of sponsoringCoachIds) {
        await syncSeatOverage(coachId).catch((err) =>
          log.error("seat_overage_sync_failed_on_client_delete", { coachId, deletedClientId: userId, err }),
        );
      }
    } catch (err) {
      log.error("seat_overage_sync_failed_on_client_delete", { deletedClientId: userId, err });
    }
  }

  // Bust the deleted user's own cached KV entries. Their sessions are revoked
  // and the auth user is about to be deleted, but a cached profile / gate /
  // categories entry would otherwise let an in-flight request (or anything
  // keyed off the id) read ghost data for up to the 5-min TTLs. Best-effort —
  // every key also expires by TTL.
  await invalidateProfileCache(env.KV_CACHE, userId).catch(() => {});
  await invalidateGateCache(env.KV_CACHE, userId).catch(() => {});
  try {
    // Dynamic import (matches removeMarketingContactForUser's pattern) — the
    // categories cache module pulls the wealth-building/household graph in,
    // which deletion callers otherwise never need.
    const { invalidateCategoriesForUser } = await import("@/lib/categories-cache");
    await invalidateCategoriesForUser(userId, env);
  } catch (err) {
    log.warn("categories_cache_bust_failed_on_delete", { userId, err });
  }
}

/**
 * Step 5b: delete every R2 object owned by the user. R2 has NO cross-DB
 * cascade, so transaction cold-archives (plaintext financial NDJSON), generated
 * data-export files, monthly-report PDFs/JSON, the cancelled-coach session-notes
 * archive, and the single-key avatar / coach brand-logo objects all survive a
 * D1-only wipe. MUST run BEFORE deleteUserD1Rows so the single keys (stored on
 * profiles / coach_profiles) are still readable. Idempotent: a missing object /
 * empty prefix is not an error.
 */
export async function deleteUserR2Objects(userId: string): Promise<{ deleted: number }> {
  const env = await getEnvAsync();
  const r2 = env.R2 as unknown as R2Bucket;
  let deleted = 0;

  // Single-key objects recorded on the profile rows — capture them before
  // deleteUserD1Rows wipes those rows. Avatars AND the coach brand logo live in
  // the PUBLIC bucket only (they're the served assets), so they're deleted from
  // `r2` (env.R2) below.
  const [profile, coachProfile] = await Promise.all([
    env.DB_CORE.prepare("SELECT avatar_r2_key FROM profiles WHERE id = ? LIMIT 1").bind(userId).first<{ avatar_r2_key: string | null }>().catch(() => null),
    env.DB_CORE.prepare("SELECT avatar_r2_key, brand_logo_r2_key FROM coach_profiles WHERE id = ? LIMIT 1").bind(userId).first<{ avatar_r2_key: string | null; brand_logo_r2_key: string | null }>().catch(() => null),
  ]);
  const singleKeys = [profile?.avatar_r2_key, coachProfile?.avatar_r2_key, coachProfile?.brand_logo_r2_key]
    .filter((k): k is string => typeof k === "string" && k.length > 0);
  for (const key of singleKeys) {
    await r2.delete(key);
    deleted++;
  }

  // User-prefixed namespaces. Since the 2026-07-01 segregation (LIFE-1) these
  // write to the PRIVATE bucket, but pre-migration objects still live in the
  // legacy public bucket — sweep BOTH so erasure is complete. R2 lists ≤1000
  // keys/call and deletes ≤1000 keys/call — paginate. Keep this list in sync
  // with every place we write a user-keyed R2 object (data-export.ts,
  // reports/monthly.ts, the daily transaction-archive cron, and the daily
  // cancelled-coach session-notes archive cron). The session-notes archive is
  // keyed on coach_id, which equals userId when a coach deletes their own
  // account — so their own archived notes are swept here.
  const sweepBuckets: R2Bucket[] = env.R2_PRIVATE ? [env.R2_PRIVATE as unknown as R2Bucket, r2] : [r2];
  for (const prefix of [
    `archives/transactions/${userId}/`,
    `archives/session-notes/${userId}/`,
    `exports/${userId}/`,
    `reports/${userId}/`,
    // Receipt attachments (migration 0137) — keys are uploader-prefixed, so a
    // user's uploads (including onto a household sibling's transactions) are
    // erased with THEIR account; the metadata rows cascade off profiles.
    `receipts/${userId}/`,
  ]) {
    for (const bucket of sweepBuckets) {
      let cursor: string | undefined = undefined;
      do {
        const listing: Awaited<ReturnType<R2Bucket["list"]>> = await bucket.list({ prefix, cursor });
        if (listing.objects.length > 0) {
          await bucket.delete(listing.objects.map((o) => o.key));
          deleted += listing.objects.length;
        }
        cursor = listing.truncated ? listing.cursor : undefined;
      } while (cursor);
    }
  }

  log.info("r2_objects_deleted", { userId, deleted });
  return { deleted };
}

/**
 * Step 5c: remove the user from the Resend marketing audience (GDPR erasure —
 * a deleted account must not linger in newsletter/product-update broadcasts).
 * Best-effort: no-op when marketing is unconfigured, suppressed on dev.
 */
export async function removeMarketingContactForUser(email: string | null): Promise<{ removed: boolean }> {
  if (!email) return { removed: false };
  const { removeMarketingContact } = await import("@/lib/marketing/audience");
  const res = await removeMarketingContact(email);
  return { removed: res === "ok" };
}

/** Step 6: delete the Supabase auth user. Treats not-found as success
 *  (idempotent). Both success paths clear the deletion tombstone — this step
 *  runs AFTER remove-marketing in the workflow order and in hardDeleteUser,
 *  so a cleared tombstone means every recovery-relevant step confirmed. A
 *  failure leaves the tombstone in place for the hourly drain to re-dispatch. */
export async function deleteAuthUserAndAudit(userId: string, email: string | null): Promise<{ idempotent: boolean }> {
  const admin = createAdminClient();
  const env = await getEnvAsync();
  const { error } = await admin.auth.admin.deleteUser(userId);

  if (error) {
    if (/not.?found|no rows|user_not_found/i.test(error.message)) {
      void auditAction({
        userId: null,
        action: "account_deletion.completed",
        resourceType: "user",
        resourceId:   userId,
        success:      true,
        metadata:     { idempotent: true, deleted_user_id: userId },
      });
      await clearDeletionTombstone(env.KV_CACHE, userId);
      return { idempotent: true };
    }
    void auditAction({
      userId,
      action:       "account_deletion.failed",
      resourceType: "user",
      resourceId:   userId,
      success:      false,
      metadata:     { reason: error.message },
    });
    throw new Error(`deleteAuthUser failed: ${error.message}`);
  }

  void auditAction({
    userId: null,
    action: "account_deletion.completed",
    resourceType: "user",
    resourceId:   userId,
    success:      true,
    metadata:     { deleted_user_id: userId, email },
  });
  await clearDeletionTombstone(env.KV_CACHE, userId);
  return { idempotent: false };
}

/** Step 7: final confirmation email. Best-effort. */
export async function sendDeletionCompletedNotification(email: string | null): Promise<void> {
  if (!email) return;
  await sendDeletionCompletedEmail(email).catch((err) => {
    log.error("completion_email_failed", { err });
  });
}

// ── hardDeleteUser ───────────────────────────────────────────────────────────

export interface HardDeleteResult {
  ok:                boolean;
  reason?:           "user_not_found";
  plaidItemsRevoked: number;
  plaidItemsFailed:  number;
}

/**
 * Sequential wrapper used by admin tooling. Each step throws on failure so
 * a partial revocation or DB wipe never reaches the auth-user delete (which
 * would orphan rows + leave Plaid billing for a user that no longer exists).
 *
 * Prefer the AccountDeletionWorkflow path for production cron use — it has
 * per-step durable retry. This wrapper is for ad-hoc ops only.
 */
export async function hardDeleteUser(userId: string): Promise<HardDeleteResult> {
  const lookup = await lookupAuthUserForDeletion(userId);
  if (!lookup.exists) {
    return { ok: true, reason: "user_not_found", plaidItemsRevoked: 0, plaidItemsFailed: 0 };
  }

  const revoke = await revokePlaidForUser(userId);
  if (revoke.failed > 0) {
    // Stop before touching Supabase identity — any failed Plaid revocation
    // means we'd be deleting the user record while Plaid keeps billing for
    // their Items. Caller can re-run; revokeAllUserPlaidItems is idempotent
    // (already-disconnected items are skipped).
    throw new Error(
      `hardDeleteUser aborted: ${revoke.failed} Plaid item(s) failed to revoke for user ${userId}. ` +
      `Resolve at /admin/orphaned-items and rerun.`,
    );
  }
  // Cancel any live processor subscription BEFORE deleteUserD1Rows wipes the
  // ref — otherwise the processor keeps billing a user that no longer exists.
  await cancelBillingForUser(userId);
  await deleteUserVectorizeEmbeddings(userId);
  await signOutUserSessions(userId);
  // R2 BEFORE D1 — the avatar keys are read off profiles, which delete-d1 wipes.
  await deleteUserR2Objects(userId);
  await deleteUserD1Rows(userId);
  await removeMarketingContactForUser(lookup.email);
  await deleteAuthUserAndAudit(userId, lookup.email);
  await sendDeletionCompletedNotification(lookup.email);

  return { ok: true, plaidItemsRevoked: revoke.revoked, plaidItemsFailed: revoke.failed };
}

// ── findDueDeletions ─────────────────────────────────────────────────────────

export async function findDueDeletions(limit = 50): Promise<string[]> {
  const env = await getEnvAsync();
  let due: string[];
  try {
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT id FROM profiles
         WHERE deletion_scheduled_at IS NOT NULL
           AND deletion_scheduled_at < ?
         LIMIT ?`,
      )
      .bind(new Date().toISOString(), limit)
      .all<{ id: string }>();
    due = (results ?? []).map((r) => r.id);
  } catch (err) {
    throw new Error(`findDueDeletions failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Errored-deletion recovery: the profiles query above can no longer see a
  // user once delete-d1 ran, so ALSO list the durable tombstones and merge in
  // any STALE ones — those belong to a workflow instance that exhausted its
  // retries after the wipe (fresh tombstones are a healthy in-flight run and
  // are skipped; re-dispatching them across the per-day instance-id boundary
  // would double-run a live instance). Best-effort: a KV listing failure
  // degrades to the profiles-only drain rather than failing the route.
  try {
    const listing = await env.KV_CACHE.list<{ createdAt?: string }>({
      prefix: DELETION_TOMBSTONE_PREFIX,
      limit:  100,
    });
    const now  = Date.now();
    const seen = new Set(due);
    const stale: string[] = [];
    for (const key of listing.keys) {
      const userId = key.name.slice(DELETION_TOMBSTONE_PREFIX.length);
      if (!userId) continue;
      const createdAtRaw = key.metadata?.createdAt;
      const createdAt = createdAtRaw ? Date.parse(createdAtRaw) : NaN;
      // Missing/unparseable metadata → treat as stale (fail toward recovery).
      const isStale = !Number.isFinite(createdAt) || now - createdAt > STALE_DELETION_TOMBSTONE_MS;
      if (!isStale) continue;
      stale.push(userId);
      if (!seen.has(userId)) {
        seen.add(userId);
        due.push(userId);
      }
    }
    if (stale.length > 0) {
      // log.error → Sentry: a stale tombstone IS an errored deletion instance
      // (half-deleted account with a live auth identity). The drain re-
      // dispatches it, but the alert must fire until the tombstone clears.
      log.error("deletion_tombstones_stale", { count: stale.length, userIds: stale.slice(0, 20) });
    }
  } catch (err) {
    log.error("deletion_tombstone_list_failed", { err });
  }

  return due;
}
