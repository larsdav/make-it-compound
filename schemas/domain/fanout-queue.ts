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
    };

export const FANOUT_QUEUE_NAME = "compound-fanout-queue";
