/**
 * Notification-preferences schemas. Mirrors of
 * app/api/notifications/preferences/route.ts — keep in lockstep.
 *
 * GET returns the full preferences object (camelCase); PATCH accepts any
 * subset of the same fields (`.strict()` on the server — do not send
 * unknown keys).
 */

import { z } from "zod";

export const nudgeFrequencySchema = z.enum(["weekly", "biweekly", "off"]);

export const preferredDaySchema = z.enum([
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
]);

/** Full object returned by GET /api/notifications/preferences. */
export const notificationPreferencesSchema = z.object({
  nudgesEnabled:             z.boolean(),
  nudgeFrequency:            nudgeFrequencySchema,
  preferredDay:              z.string(),
  emailWinsEnabled:          z.boolean(),
  emailMonthlyReportEnabled: z.boolean(),
  inappPlaidEnabled:         z.boolean(),
  inappAnomalyEnabled:       z.boolean(),
  emailAnomalyEnabled:       z.boolean(),
  emailReauthEnabled:        z.boolean(),
  emailBillRemindersEnabled: z.boolean(),
  inappMonthlyReportEnabled: z.boolean(),
  newsletterEnabled:         z.boolean(),
  productUpdatesEnabled:     z.boolean(),
  inappBudgetAlertsEnabled:  z.boolean(),
  budgetAlertThresholdPct:   z.number().int(),
  /** Sunday money-story digest (migration 0101). Optional so an app build
   *  shipping before the server deploy parses older responses. */
  weeklyDigestEnabled:       z.boolean().optional(),
  /** Daily Safe-to-Spend summary (migration 0110). Optional for the same
   *  forward-compat reason as weeklyDigestEnabled. */
  dailySummaryEnabled:       z.boolean().optional(),
  /** Milestone celebrations — goal completed/halfway, debt paid off,
   *  net-worth ladder (migration 0120). Optional for forward-compat. */
  milestonesEnabled:         z.boolean().optional(),
});
export type NotificationPreferences = z.infer<typeof notificationPreferencesSchema>;

/** Body for PATCH /api/notifications/preferences (subset of the above). */
export const notificationPreferencesPatchSchema = notificationPreferencesSchema
  .partial()
  .extend({
    budgetAlertThresholdPct: z.number().int().min(50).max(100).optional(),
  })
  .strict();
export type NotificationPreferencesPatch = z.infer<typeof notificationPreferencesPatchSchema>;
