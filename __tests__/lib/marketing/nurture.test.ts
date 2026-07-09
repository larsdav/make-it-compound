/**
 * Tests for lib/marketing/nurture.ts — coach-nurture drip enrollment state.
 *
 * Guarantees:
 *   • enrollment is an idempotent INSERT … ON CONFLICT(email) DO NOTHING —
 *     re-signup (incl. an unsubscribed or completed lead) NEVER re-enrolls
 *     or resets the sequence
 *   • emails are normalized to lowercase; first names trimmed / null
 *   • the unsubscribe token matches /unsubscribe's 48-hex TOKEN_REGEX
 *   • unsubscribeCoachNurtureByToken stamps unsubscribed_at once
 *     (COALESCE keeps the first timestamp) and returns the lead email;
 *     unknown tokens return null and write nothing
 */

import { mockD1Database } from "../../../__mocks__/cfEnvMock";
import {
  COACH_NURTURE_STEP_COUNT,
  COACH_NURTURE_STEP_OFFSET_DAYS,
  enrollCoachNurtureLead,
  newNurtureUnsubscribeToken,
  unsubscribeCoachNurtureByToken,
} from "@/lib/marketing/nurture";

describe("sequence constants", () => {
  it("has one due-day offset per step, day 0 first", () => {
    expect(COACH_NURTURE_STEP_OFFSET_DAYS).toHaveLength(COACH_NURTURE_STEP_COUNT);
    expect(COACH_NURTURE_STEP_OFFSET_DAYS).toEqual([0, 3, 7, 14, 21]);
  });
});

describe("newNurtureUnsubscribeToken", () => {
  it("mints 48-hex tokens (the /unsubscribe TOKEN_REGEX format)", () => {
    const token = newNurtureUnsubscribeToken();
    expect(token).toMatch(/^[a-f0-9]{48}$/);
    expect(newNurtureUnsubscribeToken()).not.toEqual(token);
  });
});

describe("enrollCoachNurtureLead", () => {
  it("inserts with ON CONFLICT(email) DO NOTHING and normalized fields", async () => {
    const db = mockD1Database();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });

    const result = await enrollCoachNurtureLead(db as never, {
      email: " Coach@Example.COM ",
      firstName: "  Jane ",
    });

    expect(result).toBe("enrolled");
    const sql = db.prepare.mock.calls[0][0] as string;
    expect(sql).toContain("INSERT INTO coach_nurture_enrollments");
    expect(sql).toContain("ON CONFLICT(email) DO NOTHING");

    const args = db._stmt.bind.mock.calls[0];
    expect(args[1]).toBe("coach@example.com");         // lowercased email
    expect(args[2]).toBe("Jane");                      // trimmed first name
    expect(args[3]).toMatch(/^[a-f0-9]{48}$/);         // stored unsub token
  });

  it("returns already_enrolled (and changes nothing) on a re-signup", async () => {
    const db = mockD1Database();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });

    const result = await enrollCoachNurtureLead(db as never, { email: "coach@example.com" });

    expect(result).toBe("already_enrolled");
    // Exactly one statement — the conflict-tolerant insert. No UPDATE ever
    // touches an existing row (unsubscribed/completed leads stay that way).
    expect(db.prepare).toHaveBeenCalledTimes(1);
  });

  it("stores null when no first name was captured", async () => {
    const db = mockD1Database();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });

    await enrollCoachNurtureLead(db as never, { email: "coach@example.com", firstName: "  " });

    expect(db._stmt.bind.mock.calls[0][2]).toBeNull();
  });
});

describe("unsubscribeCoachNurtureByToken", () => {
  it("stamps unsubscribed_at (first timestamp wins) and returns the email", async () => {
    const db = mockD1Database();
    db._stmt.first.mockResolvedValue({ id: "enr-1", email: "coach@example.com" });

    const email = await unsubscribeCoachNurtureByToken(db as never, "a".repeat(48));

    expect(email).toBe("coach@example.com");
    const updateSql = db.prepare.mock.calls[1][0] as string;
    expect(updateSql).toContain("SET unsubscribed_at = COALESCE(unsubscribed_at, ?)");
    expect(db._stmt.bind.mock.calls[1][1]).toBe("enr-1");
  });

  it("returns null and writes nothing for an unknown token", async () => {
    const db = mockD1Database();
    db._stmt.first.mockResolvedValue(null);

    const email = await unsubscribeCoachNurtureByToken(db as never, "b".repeat(48));

    expect(email).toBeNull();
    expect(db._stmt.run).not.toHaveBeenCalled();
  });
});
