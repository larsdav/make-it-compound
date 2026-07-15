/**
 * Per-user fanout queue messages.
 *
 * The daily cron used to do `for await (user of LIMIT 500) { heavyWork() }`
 * which capped how much of the user base each task could cover and ate the
 * CPU budget on long inner loops. The fanout queue replaces that: cron
 * scans for candidate user_ids → enqueues one message per user → consumers
 * process them in batches of 25 in parallel across many invocations. CF
 * Queues handles retries + DLQ + backoff for free.
 *
 * `kind` discriminates which task runs for a given message; each kind is
 * independent and lightweight enough to fit in the per-message CPU budget.
 *
 * Adding a new kind: extend this union AND wire the handler in
 * src/workers/queue-consumer.ts:handleFanoutBatch.
 */

export type FanoutQueueMessage =
  | {
      kind:    "bill_reminders";
      userId:  string;
      // ISO date the cron run started — guarantees that all messages in one
      // run dedupe on the same calendar day even when a queue retry crosses
      // midnight.
      runDate: string;
    }
  | {
      kind:    "transfer_pairing";
      userId:  string;
      runDate: string;
    }
  | {
      kind:        "coach_activation_reminder";
      coachId:     string;
      runDate:     string;
    }
  // ── Per-user crons, fanned out (was inline BATCH=200 loops) ──────────────
  // The producer (runWeeklyScoreCron / runNudgeCron / runMonthlyReportCron)
  // scans every eligible user and enqueues one of these per user. Each
  // per-user unit of work is idempotent (ON CONFLICT / dedup ledger / R2
  // head-check) so a queue retry across a wrap boundary is harmless.
  | {
      kind:      "weekly_score";
      userId:    string;
      // The Monday (YYYY-MM-DD) the score is for — frozen at producer time so
      // a retry hours later still writes the row for the intended week.
      scoreDate: string;
      runDate:   string;
    }
  | {
      kind:    "mid_month_nudge";
      userId:  string;
      runDate: string;
    }
  | {
      kind:     "monthly_report";
      userId:   string;
      // Prior-month key (YYYY-MM) the report covers — frozen at producer time.
      monthKey: string;
      runDate:  string;
    }
  | {
      kind:      "weekly_win";
      userId:    string;
      // The Monday (YYYY-MM-DD) of the week being celebrated — frozen at
      // producer time so a retry still keys the weekly_wins row to the right
      // week (idempotent via ON CONFLICT (user_id, week_start)).
      weekStart: string;
      runDate:   string;
    }
  | {
      kind:    "weekly_digest";
      userId:  string;
      // Run timestamp — the digest window is the 7 days before this date;
      // frozen at producer time so a retry composes the same week.
      runDate: string;
    }
  | {
      kind:    "daily_safe_to_spend";
      userId:  string;
      // Run timestamp — the dedup id keys on this calendar day so a retry
      // crossing midnight still collapses onto the intended day.
      runDate: string;
    }
  // ── Converted from inline-scan crons (perf audit 2026-07-10) ─────────────
  // wrapped/net-worth-milestones/plus-upsell/annual-switch/meeting-cadence
  // used to do a flat LIMIT scan + an inline per-candidate loop of several D1
  // reads/writes inside ONE cron invocation — past a few hundred candidates
  // that blows the ~1,000-subrequest-per-invocation ceiling. Each now scans
  // with keyset pagination and enqueues one message per candidate; the
  // per-candidate body (dedup checks, prefs, sends) is unchanged, just moved
  // into the matching *OneUser/*ForCadence consumer function.
  | {
      kind:   "net_worth_milestone";
      userId: string;
    }
  | {
      kind:   "wrapped";
      userId: string;
      // Wrapped year, frozen at producer time (Dec 26–31 dispatcher) so a
      // delayed/retried message still celebrates the intended year.
      year:   number;
    }
  | {
      kind:   "plus_upsell";
      userId: string;
    }
  | {
      kind:   "annual_switch";
      userId: string;
    }
  | {
      // One (coach, client) pre-session-brief send. Carries only the
      // coach_meeting_cadences row id — the consumer re-fetches the row fresh
      // (mirrors coach_activation_reminder) so a cadence rescheduled or
      // turned off between scan and processing is respected.
      kind:      "coach_session_brief";
      cadenceId: string;
    }
  | {
      // One receipt-extraction run (transaction attachment OR inbox receipt).
      // Moved off /__run-receipt-extract's ctx.waitUntil (2026-07-15): the
      // full ladder (PDF text + raster + vision, up to ~75s wall) outlives
      // the post-response waitUntil window and the runtime killed it
      // silently — no status write, no log, rows stuck 'pending' forever.
      // Queue delivery gets minutes of budget plus retries + DLQ. The
      // runner is idempotent (terminal status overwrites 'pending').
      kind:         "receipt_extract";
      attachmentId: string;
      r2Key:        string;
      contentType:  string;
      uploaderId:   string;
      txnOwnerId:   string;
      categories:   { id: string; name: string; icon: string; color: string; is_income: boolean }[];
      table:        "transaction_attachments" | "receipt_inbox";
    };

export const FANOUT_QUEUE_NAME = "compound-fanout-queue";
