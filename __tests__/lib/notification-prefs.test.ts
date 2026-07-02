/**
 * Tests for lib/notification-prefs.ts
 *
 *   1. getNotificationPrefs hydrates a row, defaults to all-enabled when the
 *      row is missing, and fails OPEN (all-enabled) on a D1 error.
 *   2. gateForNotificationType maps gated types to the right column and
 *      leaves always-on types ungated (null).
 */

import { mockD1Database } from "../../__mocks__/cfEnvMock";
import {
  getNotificationPrefs,
  gateForNotificationType,
  DEFAULT_NOTIFICATION_PREFS,
} from "@/lib/notification-prefs";
import type { D1Database } from "@cloudflare/workers-types";

function dbReturning(first: unknown) {
  const db = mockD1Database();
  db._stmt.first.mockResolvedValue(first);
  return db as unknown as D1Database & { _stmt: ReturnType<typeof mockD1Database>["_stmt"] };
}

describe("getNotificationPrefs", () => {
  it("returns all-enabled defaults when no row exists", async () => {
    const db = dbReturning(null);
    const prefs = await getNotificationPrefs(db, "u1");
    expect(prefs).toEqual(DEFAULT_NOTIFICATION_PREFS);
  });

  it("hydrates 0/1 columns into booleans", async () => {
    const db = dbReturning({
      nudges_enabled: 1,
      nudge_frequency: "biweekly",
      preferred_day: "friday",
      email_wins_enabled: 0,
      email_monthly_report_enabled: 1,
      inapp_plaid_enabled: 0,
      inapp_anomaly_enabled: 1,
      email_anomaly_enabled: 0,
      email_reauth_enabled: 1,
      email_bill_reminders_enabled: 0,
      newsletter_enabled: 0,
      product_updates_enabled: 1,
    });
    const prefs = await getNotificationPrefs(db, "u1");
    expect(prefs.nudgeFrequency).toBe("biweekly");
    expect(prefs.emailWinsEnabled).toBe(false);
    expect(prefs.inappPlaidEnabled).toBe(false);
    expect(prefs.emailAnomalyEnabled).toBe(false);
    expect(prefs.inappAnomalyEnabled).toBe(true);
    expect(prefs.newsletterEnabled).toBe(false);
    expect(prefs.productUpdatesEnabled).toBe(true);
  });

  it("fails open (all-enabled) when the D1 read throws", async () => {
    const db = mockD1Database();
    db._stmt.first.mockRejectedValue(new Error("d1 down"));
    const prefs = await getNotificationPrefs(db as unknown as D1Database, "u1");
    expect(prefs).toEqual(DEFAULT_NOTIFICATION_PREFS);
  });

  it("scopes the read by user_id", async () => {
    const db = dbReturning(null);
    await getNotificationPrefs(db, "user-xyz");
    expect(db._stmt.bind).toHaveBeenCalledWith("user-xyz");
    const prepare = db.prepare as unknown as jest.Mock;
    const sql = prepare.mock.calls[0][0] as string;
    expect(sql).toMatch(/WHERE user_id = \?/);
  });
});

describe("gateForNotificationType", () => {
  const enabled = { ...DEFAULT_NOTIFICATION_PREFS };
  const allOff = {
    ...DEFAULT_NOTIFICATION_PREFS,
    inappPlaidEnabled: false,
    inappAnomalyEnabled: false,
  };

  it("gates plaid types on inappPlaidEnabled", () => {
    for (const t of ["plaid_reauth_required", "plaid_sync_failed", "plaid_connected"] as const) {
      const gate = gateForNotificationType(t);
      expect(gate).not.toBeNull();
      expect(gate!(enabled)).toBe(true);
      expect(gate!(allOff)).toBe(false);
    }
  });

  it("gates spending_anomaly on inappAnomalyEnabled", () => {
    const gate = gateForNotificationType("spending_anomaly");
    expect(gate).not.toBeNull();
    expect(gate!(enabled)).toBe(true);
    expect(gate!(allOff)).toBe(false);
  });

  it("gates monthly_report on inappMonthlyReportEnabled", () => {
    const gate = gateForNotificationType("monthly_report");
    expect(gate).not.toBeNull();
    expect(gate!(enabled)).toBe(true);
    expect(gate!({ ...DEFAULT_NOTIFICATION_PREFS, inappMonthlyReportEnabled: false })).toBe(false);
  });

  it("leaves always-on types ungated (null)", () => {
    for (const t of [
      "unusual_activity",
      "data_export_ready",
      "account_deletion_scheduled",
      "coach_connected",
      "coach_message",
      // Money owed to the coach — billing signal, explicitly always-on
      // (NOTIF-6: must not depend on the default-case fallback).
      "coach_invoice",
      "subscription_payment_failed",
      "subscription_superseded",
      "system",
    ] as const) {
      expect(gateForNotificationType(t)).toBeNull();
    }
  });
});
