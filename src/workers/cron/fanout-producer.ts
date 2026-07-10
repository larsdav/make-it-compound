/**
 * Shared producer-side helpers for the per-user fanout queue.
 *
 * The per-user crons (weekly-score, nudge, monthly-report) used to process at
 * most BATCH=200 users inline per run, cursor-paginated across runs. Because
 * those crons only fire once per week/month, the effective coverage was
 * `200 users / week` — at >200 eligible users a given user was scored/emailed
 * once every `ceil(N/200)` weeks instead of every week. See
 * docs/ledger-sharding-runbook.md and the perf audit for the full write-up.
 *
 * The fix: the cron is now a *producer*. It scans the WHOLE eligible set with
 * keyset pagination and enqueues one `compound-fanout-queue` message per user.
 * The consumer (handleFanoutBatch) processes them in parallel batches with CF
 * Queues handling retry / backoff / DLQ. Coverage is now "every eligible user,
 * every run" with no inline CPU cliff.
 *
 * Both helpers here are intentionally tiny and binding-agnostic so every
 * producer shares the same chunking + pagination contract.
 */

import type { Queue } from "@cloudflare/workers-types";
import type { FanoutQueueMessage } from "@/schemas/domain/fanout-queue";

/**
 * Shared eligibility predicate for the engagement producers (daily
 * safe-to-spend, weekly digest/score, wins, nudges, monthly report, wrapped).
 *
 * A user is engagement-eligible when they are ENTITLED to the app — the same
 * three sources as `gateForApp`/`isEntitledToApp` (2026-07-10; previously
 * only an OWN sub counted, so household-covered partners and coach-sponsored
 * clients were silently excluded from EVERY engagement cron — no weekly
 * score, no digests — the same failure family as the founder gap below):
 *   1. own active/trialing consumer subscription;
 *   2. household coverage — any member of the user's household holds an
 *      active/trialing sub (a household shares one sub; the covered partner
 *      is a full user);
 *   3. an ACTIVE sponsored seat (`status='active'` — engagement stops the
 *      moment a seat is revoked/lapsed, deliberately NOT extended by
 *      gateForApp's 14-day access grace: a lapsing seat keeps app access
 *      but outbound sends stop);
 *   4. OR they are the platform admin — the same two-signal check
 *      (`role='admin'` AND email = ADMIN_EMAIL, never role alone) as
 *      `isPlatformAdmin`. This is founder-bypass site (5) in the CLAUDE.md
 *      platform-admin contract: the 2026-07-06 supersede-cancel of the
 *      founder's personal sub silently dropped them from EVERY engagement
 *      cron, because each producer's `JOIN subscriptions … status IN
 *      ('active','trialing')` treated the founder as churned (same failure
 *      family as bypass sites 1–4).
 *
 * The fragment assumes the producer aliases profiles as `p`, and takes ONE
 * bind: the lowercased ADMIN_EMAIL (use `adminEmailBind`). An unset/blank
 * ADMIN_EMAIL binds "" which matches no row — fails closed, exactly the
 * pre-bypass behavior. EXISTS (not JOIN) so a user with multiple subscription
 * rows can never be enqueued twice. Guarded by
 * __tests__/src/workers/cron/engagement-eligibility.test.ts (real-SQL harness).
 */
export const ENGAGEMENT_ELIGIBLE_SQL = `(
             EXISTS (SELECT 1 FROM subscriptions s
                     WHERE s.user_id = p.id AND s.status IN ('active','trialing'))
             OR (p.household_id IS NOT NULL AND EXISTS (
                     SELECT 1 FROM profiles hp
                     JOIN subscriptions hs ON hs.user_id = hp.id
                     WHERE hp.household_id = p.household_id
                       AND hs.status IN ('active','trialing')))
             OR EXISTS (SELECT 1 FROM sponsored_seats ss
                        WHERE ss.client_user_id = p.id AND ss.status = 'active')
             OR (p.role = 'admin' AND lower(p.email) = ?)
           )`;

/** The single bind for ENGAGEMENT_ELIGIBLE_SQL. */
export function adminEmailBind(env: { ADMIN_EMAIL?: string }): string {
  return (env.ADMIN_EMAIL ?? "").trim().toLowerCase();
}

/**
 * Local-time send window for user-facing push producers (2026-07-09).
 *
 * The 09:00 UTC dispatcher lands pushes at 1–4am for US timezones (quiet
 * hours were removed 2026-07-07 — per-channel prefs are the only send/no-send
 * control, so TIMING is handled here at the producer instead). Returns the
 * per-message `delaySeconds` that shifts delivery into a 09:00–20:59 window
 * in the user's `profiles.preferred_timezone`:
 *   • no/invalid timezone, or already inside the window → 0 (send now)
 *   • otherwise → seconds until the next 09:00 local, capped at CF Queues'
 *     12h delay maximum (a 21:00-local edge case lands ~08:59 — close enough).
 *
 * Delay only shifts DELIVERY: `runDate`/`weekStart`/dedupe keys stay frozen at
 * producer time, so a delayed message still writes the intended day's row.
 */
export function sendWindowDelaySeconds(
  timezone: string | null | undefined,
  now: Date = new Date(),
): number {
  if (!timezone) return 0;
  let minutes: number;
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone, hour12: false, hour: "2-digit", minute: "2-digit",
    }).formatToParts(now);
    const h = Number(parts.find((p) => p.type === "hour")?.value);
    const m = Number(parts.find((p) => p.type === "minute")?.value);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
    minutes = (h % 24) * 60 + m; // some ICU locales render midnight as "24"
  } catch {
    return 0; // unknown/garbage tz string — fail toward sending now
  }
  const WINDOW_START = 9 * 60;   // 09:00 local
  const WINDOW_END   = 21 * 60;  // last send 20:59 local
  if (minutes >= WINDOW_START && minutes < WINDOW_END) return 0;
  const untilStart =
    minutes < WINDOW_START ? WINDOW_START - minutes : 24 * 60 - minutes + WINDOW_START;
  return Math.min(untilStart * 60, 43_200); // CF Queues max delay: 12h
}

/** A producer scan row: bare user id, or id + a delivery delay. */
export type FanoutTarget = string | { id: string; delaySeconds?: number };

/**
 * Queue.sendBatch is capped at 100 messages per call. Chunk larger lists into
 * 100-message batches. (Previously a private helper in daily.ts — hoisted here
 * so every producer uses one implementation.) Entries may carry a per-message
 * `delaySeconds` (send-window shifting); bare messages send immediately.
 */
export async function sendFanoutBatch(
  queue:    Queue<unknown>,
  messages: Array<FanoutQueueMessage | { body: FanoutQueueMessage; delaySeconds?: number }>,
): Promise<void> {
  const CHUNK = 100;
  const entries = messages.map((m) =>
    "kind" in m ? { body: m, delaySeconds: undefined } : m,
  );
  for (let i = 0; i < entries.length; i += CHUNK) {
    const slice = entries.slice(i, i + CHUNK);
    await queue.sendBatch(
      slice.map(({ body, delaySeconds }) =>
        delaySeconds && delaySeconds > 0 ? { body, delaySeconds } : { body },
      ),
    );
  }
}

/**
 * Keyset-paginate an eligible-user query and enqueue one fanout message per
 * row, covering the ENTIRE eligible set in a single cron invocation.
 *
 * `nextPage(cursor, limit)` must run the producer's own SELECT with
 * `... AND <idCol> > ? ORDER BY <idCol> LIMIT ?` and return the page's ids in
 * ascending id order. The loop advances the cursor to the last id of each page
 * and stops when a page is short (fewer than `pageSize` rows).
 *
 * Returns the total number of messages enqueued. Producer work is cheap (id
 * reads + queue sends) so a full scan fits comfortably in the cron CPU budget
 * even at hundreds of thousands of users; the expensive per-user work happens
 * later in the consumer, one message at a time.
 */
export async function scanAndEnqueue(
  queue:       Queue<unknown>,
  nextPage:    (cursor: string, limit: number) => Promise<FanoutTarget[]>,
  makeMessage: (userId: string) => FanoutQueueMessage,
  pageSize     = 1_000,
): Promise<number> {
  let cursor = "";
  let total  = 0;
  // Hard safety bound: at pageSize=1000 this caps a single run at 5M users,
  // far past the shard-needed threshold. Prevents an unbounded loop if a
  // buggy nextPage ever returns a non-advancing cursor.
  for (let guard = 0; guard < 5_000; guard++) {
    const page = await nextPage(cursor, pageSize);
    if (page.length === 0) break;
    const targets = page.map((t) => (typeof t === "string" ? { id: t } : t));
    await sendFanoutBatch(
      queue,
      targets.map((t) => ({ body: makeMessage(t.id), delaySeconds: t.delaySeconds })),
    );
    total += targets.length;
    if (targets.length < pageSize) break;
    cursor = targets[targets.length - 1]!.id;
  }
  return total;
}
