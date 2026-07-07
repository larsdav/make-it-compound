/**
 * Method-aware product events (Gap 4) — Zod-validated payloads over the
 * Analytics Engine `track()` helper.
 *
 * Why this exists: the post-launch product questions ("which method has the
 * best onboarding completion rate?", "which has the lowest 30-day churn?")
 * are only answerable if every funnel/engagement event carries the budget
 * method consistently. This module is the single vocabulary: one Zod schema
 * per event, one typed emitter, one place that decides how a payload maps
 * onto the AE blob/double slots.
 *
 * Rules (same as track.ts, enforced here):
 *   - Fire-and-forget: trackEvent() never throws and is never awaited.
 *     `writeDataPoint` is synchronous and non-blocking, so callers don't
 *     need ctx.waitUntil() — calling it inline never blocks a request.
 *   - No PII: UUIDs only. Free-text user content (custom fund names, custom
 *     category-group names) is replaced with "custom" before emission —
 *     only allowlisted preset names from lib/budget-methods/defaults.ts
 *     pass through.
 *   - An invalid payload drops the event (logged) — it never breaks the
 *     caller and never writes a malformed datapoint.
 *
 * Datapoint mapping (extends the track.ts schema — blob positions frozen):
 *   blob1 = event name        blob2/index1 = primary actor UUID
 *   blob3 = coachId or ""     blob4 = metadata JSON (all other fields)
 *   double1 = the event's designated numeric field (VALUE_FIELDS) or 1
 *
 * Query definitions over these events: lib/analytics/queries.ts.
 * Call-site map: docs/product-analytics.md.
 */

import { z } from "zod";
import type { AnalyticsEngineDataset } from "@cloudflare/workers-types";
import { track, type MethodAwareEvent } from "@/lib/analytics/track";
import { BUDGET_METHODS } from "@/lib/budget-methods/types";
import { logger } from "@/lib/log";

const log = logger.child({ module: "analytics.events" });

const budgetMethod = z.enum(BUDGET_METHODS);
/** Where the user entered the funnel. `coach_invite` = has an active coach
 *  connection at selection time; `migration` = the /app/welcome-back path. */
const onboardingSource = z.enum(["new_signup", "migration", "coach_invite"]);
const uuid = z.string().uuid();

export const methodEventSchemas = {
  // ── Onboarding funnel ─────────────────────────────────────────────────────
  "onboarding.method_picker_viewed": z.object({
    user_id: uuid,
    source:  onboardingSource,
  }),
  "onboarding.method_selected": z.object({
    user_id: uuid,
    method:  budgetMethod,
    source:  onboardingSource,
  }),
  "onboarding.step_completed": z.object({
    user_id:   uuid,
    method:    budgetMethod,
    step:      z.number().int().min(1),
    step_name: z.string().min(1).max(40), // e.g. 'fixed_bills', 'sinking_funds'
  }),
  // Fired by the daily cron for setups still incomplete 24h after creation
  // (one-day created_at window so each setup fires exactly once). The flows
  // don't persist per-step progress, so last_completed_step is null when
  // unknowable.
  "onboarding.abandoned": z.object({
    user_id:             uuid,
    method:              budgetMethod,
    last_completed_step: z.number().int().min(0).nullable(),
    hours_since_started: z.number().min(0),
  }),
  // Fired by the daily cron when the "finish your setup" nudge email goes out
  // (same 24–48h window as onboarding.abandoned; once per user ever — growth
  // WS-5, src/workers/cron/onboarding-nudge.ts).
  "onboarding.nudge_sent": z.object({
    user_id: uuid,
  }),
  "onboarding.completed": z.object({
    user_id:             uuid,
    method:              budgetMethod,
    source:              onboardingSource,
    steps_completed:     z.number().int().min(1),
    minutes_to_complete: z.number().min(0), // completed_at − budget_setup.created_at
  }),

  // ── Method change + restore (Sprint 5) ────────────────────────────────────
  "method.changed": z.object({
    user_id:     uuid,
    from_method: budgetMethod.nullable(), // null = no prior active setup row
    to_method:   budgetMethod,
    changed_by:  z.enum(["user", "coach"]),
    had_coach:   z.boolean(),
  }),
  "method.restore_offered": z.object({
    user_id:             uuid,
    method:              budgetMethod, // method being restored to
    days_since_archived: z.number().min(0),
  }),
  "method.restored": z.object({
    user_id:             uuid,
    method:              budgetMethod,
    days_since_archived: z.number().min(0),
  }),
  // NOT server-emitted today: declining the restore offer is pure client
  // navigation (the user continues into fresh onboarding), and client-side
  // beacons to a public tracking endpoint are a spam vector we deliberately
  // avoid (docs/product-analytics.md). Derive declines as
  // restore_offered − restored in queries; wire this only if a decline ever
  // gets a server seam.
  "method.restore_declined": z.object({
    user_id: uuid,
    method:  budgetMethod,
  }),

  // ── Household ─────────────────────────────────────────────────────────────
  "household.invite_sent": z.object({
    owner_id: uuid,
  }),
  "household.invite_accepted": z.object({
    owner_id:        uuid,
    partner_id:      uuid,
    hours_to_accept: z.number().min(0),
  }),
  // Fired by the daily cron for invites that expired in the last day.
  "household.invite_expired": z.object({
    owner_id: uuid,
  }),
  // Fired by the daily cron when the 48h-before-expiry reminder goes out to a
  // pending invitee (token rotated + fresh link emailed — growth WS-7).
  "household.invite_reminder_sent": z.object({
    owner_id: uuid,
  }),
  // null days_as_household = join date unknowable (no accepted invitation
  // row found for the member, e.g. pre-invitation-system households).
  "household.partner_removed": z.object({
    owner_id:          uuid,
    days_as_household: z.number().min(0).nullable(),
  }),
  // Fired when a member leaves on their own (POST /api/household/leave) —
  // same seam as partner_removed (removeHouseholdMember, removedBy="self").
  "household.partner_left": z.object({
    owner_id:          uuid,
    days_as_household: z.number().min(0).nullable(),
  }),

  // ── Coach-client ──────────────────────────────────────────────────────────
  "coach.client_method_changed": z.object({
    coach_id:    uuid,
    client_id:   uuid,
    from_method: budgetMethod.nullable(),
    to_method:   budgetMethod,
    force_reset: z.boolean(),
  }),
  // method null = generation failed before the method was resolved, or a
  // pre-Sprint-3 cached prep without one.
  "coach.session_prep_generated": z.object({
    coach_id:   uuid,
    client_id:  uuid,
    method:     budgetMethod.nullable(),
    success:    z.boolean(),
    was_cached: z.boolean(),
  }),
  "coach.nudge_sent": z.object({
    coach_id:     uuid,
    client_id:    uuid,
    rate_limited: z.boolean(),
  }),

  // ── Plan Ahead sinking funds ──────────────────────────────────────────────
  // fund_name is the suggested-preset name only (SUGGESTED_SINKING_FUNDS in
  // lib/budget-methods/defaults.ts); any user-typed name is sent as "custom"
  // so free-text user content never reaches analytics.
  "sinking_fund.created": z.object({
    user_id:                    uuid,
    fund_name:                  z.string().min(1).max(40),
    monthly_contribution_cents: z.number().int().min(0),
  }),
  // No milestone detector exists yet (sinking-fund progress is computed at
  // read time, never observed server-side). Schema reserved — wire it when a
  // progress detector ships (natural home: the fund-metrics drain cron).
  "sinking_fund.milestone_reached": z.object({
    user_id:       uuid,
    fund_name:     z.string().min(1).max(40),
    pct_of_target: z.union([z.literal(25), z.literal(50), z.literal(75), z.literal(100)]),
  }),

  // ── Zero-based ────────────────────────────────────────────────────────────
  // category_group is the preset group name only (ZERO_BASED_DEFAULT_GROUPS);
  // user-created groups are sent as "custom". is_custom = the category name
  // is not one of the suggested defaults for its group.
  "zero_based.category_added": z.object({
    user_id:        uuid,
    category_group: z.string().min(1).max(40),
    is_custom:      z.boolean(),
  }),
  "zero_based.transaction_categorized": z.object({
    user_id:    uuid,
    source:     z.enum(["ai", "manual", "rule"]),
    confidence: z.number().min(0).max(1).nullable(), // null = manual/rule
  }),
  // No bulk clear-review endpoint exists today (mappings are saved one at a
  // time) — schema reserved for when one ships.
  "zero_based.uncategorized_cleared": z.object({
    user_id:                  uuid,
    transactions_categorized: z.number().int().min(1),
  }),

  // ── Envelope (Sprint 7) ───────────────────────────────────────────────────
  // envelope_name is allowlisted against the presets in
  // lib/budget-methods/defaults.ts at the call site; user-typed names are
  // sent as "custom" (free-text user content never reaches analytics).
  "envelope.envelope_added": z.object({
    user_id:       uuid,
    envelope_name: z.string().min(1).max(40),
    is_custom:     z.boolean(),
  }),
  "envelope.transaction_categorized": z.object({
    user_id:    uuid,
    source:     z.enum(["ai", "manual", "rule"]),
    confidence: z.number().min(0).max(1).nullable(), // null = manual/rule
  }),
  // Fired by the summary read when a month roll materializes new ledger rows
  // (deduped naturally — the roll inserts once per month).
  "envelope.month_rolled": z.object({
    user_id:              uuid,
    envelopes:            z.number().int().min(1),
    negative_carry_count: z.number().int().min(0),
  }),

  // ── Bucket → goal/debt links (envelope + zero-based) ─────────────────────
  // created/removed fire from the link CRUD route (owner-only); applied/
  // reversed fire from the auto-apply seam in lib/budget-methods/
  // target-links.ts on mapping changes. No bucket or target names — PII.
  "bucket_link.created": z.object({
    user_id:     uuid,
    method:      budgetMethod,
    target_kind: z.enum(["debt", "goal"]),
    apply_mode:  z.enum(["full", "fixed", "principal"]),
  }),
  "bucket_link.removed": z.object({
    user_id: uuid,
    method:  budgetMethod,
  }),
  "bucket_link.applied": z.object({
    user_id:      uuid,
    method:       budgetMethod,
    target_kind:  z.enum(["debt", "goal"]),
    amount_cents: z.number().int().min(0),
  }),
  "bucket_link.reversed": z.object({
    user_id:      uuid,
    method:       budgetMethod,
    target_kind:  z.enum(["debt", "goal"]),
    amount_cents: z.number().int().min(0),
  }),

  // ── 50/30/20 ──────────────────────────────────────────────────────────────
  // The setup UI exposes sliders, not named presets — preset is DERIVED at
  // the seam: exactly 50/30/20 = 'classic', anything else = 'custom'. The
  // aggressive_saver / debt_focus labels are reserved for when the UI grows
  // named presets.
  "fifty_thirty_twenty.preset_selected": z.object({
    user_id: uuid,
    preset:  z.enum(["classic", "aggressive_saver", "debt_focus", "custom"]),
  }),
  // Needs a deduped detector (same family as lib/budget/threshold-alerts) —
  // firing from the summary read path would emit once per page view. Schema
  // reserved until the detector ships.
  "fifty_thirty_twenty.bucket_over_target": z.object({
    user_id:     uuid,
    bucket:      z.enum(["needs", "wants", "savings"]),
    over_by_pct: z.number().min(0),
  }),

  // ── Custom method (Sprint 4) ──────────────────────────────────────────────
  "custom.template_created": z.object({
    coach_id:               uuid,
    bucket_count:           z.number().int().min(0),
    has_percentage_targets: z.boolean(),
    has_fixed_targets:      z.boolean(),
    has_untargeted_buckets: z.boolean(),
  }),
  "custom.template_updated": z.object({
    coach_id:     uuid,
    bucket_count: z.number().int().min(0),
  }),
  "custom.client_override_applied": z.object({
    coach_id:  uuid,
    client_id: uuid,
  }),

  // ── Pay Yourself First (Sprint 6) ─────────────────────────────────────────
  // target_pct is always the percentage view of the target (computed for
  // fixed_amount targets) so the two target types stay comparable.
  "pyf.target_set": z.object({
    user_id:     uuid,
    target_type: z.enum(["fixed_amount", "percentage"]),
    target_pct:  z.number().min(0),
  }),
  // Fired by the summary read path at most once per user per month (KV
  // dedup) when the best-effort detector first sees the transfer.
  "pyf.savings_transfer_detected": z.object({
    user_id:                uuid,
    days_after_month_start: z.number().min(0),
  }),
  "pyf.transaction_flagged": z.object({
    user_id:      uuid,
    amount_cents: z.number().int().min(0),
  }),
  // Fired by the summary read path at most once per user per month (KV
  // dedup) when month spend first crosses available-to-spend.
  "pyf.over_available": z.object({
    user_id:      uuid,
    over_by_cents: z.number().int().min(0),
    over_by_pct:   z.number().min(0),
  }),
  // The key retention metric for the PYF on-ramp thesis — fired by
  // POST /api/budget-method/change when from_method === 'pay_yourself_first'.
  // Don't remove without discussion (CLAUDE.md rule).
  "pyf.method_upgraded": z.object({
    user_id:       uuid,
    upgraded_to:   budgetMethod,
    months_on_pyf: z.number().min(0),
  }),

  // ── AI summaries (Sprint 3) ───────────────────────────────────────────────
  // method null = user has no resolved budget method (neutral generator ran).
  "ai.spending_summary_generated": z.object({
    user_id:    uuid,
    method:     budgetMethod.nullable(),
    success:    z.boolean(),
    latency_ms: z.number().min(0),
  }),
  // The only anomaly detector today is the category-spend spike
  // (AnomalySignal) — anomaly_type is 'category_spike' until more ship.
  "ai.anomaly_detected": z.object({
    user_id:      uuid,
    method:       budgetMethod.nullable(),
    anomaly_type: z.string().min(1).max(40),
  }),
  // days_inactive null = the re-engagement queue message predates the field.
  "ai.re_engagement_sent": z.object({
    user_id:       uuid,
    method:        budgetMethod.nullable(),
    days_inactive: z.number().min(0).nullable(),
  }),

  // ── Dashboard engagement ──────────────────────────────────────────────────
  // method null = no completed setup yet (the in-progress dashboard card).
  "dashboard.viewed": z.object({
    user_id:    uuid,
    method:     budgetMethod.nullable(),
    is_partner: z.boolean(), // household member who is not the owner
  }),
  "dashboard.transaction_reassigned": z.object({
    user_id: uuid,
    method:  budgetMethod,
  }),

  // ── Ledger-category → bucket links (migration 0098) ─────────────────────
  // The single-dropdown unification: picking the linked ledger category on a
  // transaction also assigns the method bucket. back_applied = current-month
  // unmapped transactions filled at creation time.
  "method.category_link_created": z.object({
    user_id:      uuid,
    method:       budgetMethod,
    back_applied: z.number().int().min(0),
  }),
  "method.category_link_removed": z.object({
    user_id: uuid,
    method:  budgetMethod,
  }),

  // ── Existing-user migration ───────────────────────────────────────────────
  "migration.interstitial_shown": z.object({
    user_id: uuid,
  }),
  "migration.completed": z.object({
    user_id:                    uuid,
    method:                     budgetMethod,
    days_since_account_created: z.number().min(0),
  }),
  // Fired by the daily cron: prompted 7 days ago, still no completed setup.
  "migration.abandoned": z.object({
    user_id: uuid,
  }),
} as const satisfies Record<MethodAwareEvent, z.ZodTypeAny>;

export type MethodEventName = keyof typeof methodEventSchemas;
export type MethodEventPayload<E extends MethodEventName> = z.infer<
  (typeof methodEventSchemas)[E]
>;

/**
 * Which numeric payload field rides in double1 (`value`) so AE aggregations
 * (AVG/quantiles/SUM) work without parsing the metadata JSON. Events absent
 * here write the default value 1 (pure counters). The field is ALSO kept in
 * the metadata blob so per-event payloads stay self-describing.
 */
const VALUE_FIELDS: Partial<Record<MethodEventName, string>> = {
  "onboarding.step_completed":           "step",
  "onboarding.abandoned":                "hours_since_started",
  "onboarding.completed":                "minutes_to_complete",
  "method.restore_offered":              "days_since_archived",
  "method.restored":                     "days_since_archived",
  "household.invite_accepted":           "hours_to_accept",
  "household.partner_removed":           "days_as_household",
  "household.partner_left":              "days_as_household",
  "sinking_fund.created":                "monthly_contribution_cents",
  "sinking_fund.milestone_reached":      "pct_of_target",
  "zero_based.transaction_categorized":  "confidence",
  "zero_based.uncategorized_cleared":    "transactions_categorized",
  "envelope.transaction_categorized":    "confidence",
  "envelope.month_rolled":               "negative_carry_count",
  "bucket_link.applied":                 "amount_cents",
  "bucket_link.reversed":                "amount_cents",
  "method.category_link_created":        "back_applied",
  "fifty_thirty_twenty.bucket_over_target": "over_by_pct",
  "custom.template_created":             "bucket_count",
  "custom.template_updated":             "bucket_count",
  "pyf.target_set":                      "target_pct",
  "pyf.savings_transfer_detected":       "days_after_month_start",
  "pyf.transaction_flagged":             "amount_cents",
  "pyf.over_available":                  "over_by_cents",
  "pyf.method_upgraded":                 "months_on_pyf",
  "ai.spending_summary_generated":       "latency_ms",
  "ai.re_engagement_sent":               "days_inactive",
  "migration.completed":                 "days_since_account_created",
};

/**
 * Validate + emit a method-aware event. Fire-and-forget: never await, never
 * throws. The primary actor (user_id / owner_id / client_id / coach_id, in
 * that precedence) becomes blob2 + index1; coach_id rides blob3; every other
 * field is stringified into the metadata blob (nulls omitted).
 */
export function trackEvent<E extends MethodEventName>(
  env:     { ANALYTICS?: AnalyticsEngineDataset },
  event:   E,
  payload: MethodEventPayload<E>,
): void {
  const parsed = methodEventSchemas[event].safeParse(payload);
  if (!parsed.success) {
    // A bad payload is a programming error worth surfacing in logs, but it
    // must never break the caller — drop the event.
    log.warn("invalid_event_payload", { event, issues: parsed.error.flatten() });
    return;
  }
  const data = parsed.data as Record<string, unknown>;

  const userId =
    (data.user_id ?? data.owner_id ?? data.client_id ?? data.coach_id) as string | undefined;
  const coachId = data.coach_id as string | undefined;

  const valueField = VALUE_FIELDS[event];
  const rawValue = valueField ? data[valueField] : undefined;
  const value = typeof rawValue === "number" ? rawValue : undefined;

  const metadata: Record<string, string> = {};
  for (const [k, v] of Object.entries(data)) {
    if (k === "user_id" || k === "owner_id" || k === "coach_id") continue;
    if (v === null || v === undefined) continue;
    metadata[k] = String(v);
  }

  track(env, event, { userId, coachId, metadata, value });
}
