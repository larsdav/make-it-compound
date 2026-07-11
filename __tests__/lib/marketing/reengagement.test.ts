/**
 * Tests for lib/marketing/reengagement.ts — coach re-engagement drip
 * enrollment state (Track A2: applied at /coaches/apply, never picked a
 * paid plan).
 *
 * Guarantees (mirror nurture.test.ts):
 *   • enrollment is an idempotent INSERT … ON CONFLICT(email) DO NOTHING —
 *     re-application (incl. an unsubscribed or completed applicant) NEVER
 *     re-enrolls or resets the sequence
 *   • emails are normalized to lowercase; first names trimmed / null; the
 *     applicant's user_id is stored (the cron's compound-core gate needs it)
 *   • the unsubscribe token matches /unsubscribe's 48-hex TOKEN_REGEX
 *   • unsubscribeCoachReengagementByToken stamps unsubscribed_at once
 *     (COALESCE keeps the first timestamp) and returns the applicant email;
 *     unknown tokens return null and write nothing
 */

import { mockD1Database } from "../../../__mocks__/cfEnvMock";
import {
  COACH_REENGAGEMENT_STEP_COUNT,
  COACH_REENGAGEMENT_STEP_OFFSET_DAYS,
  enrollCoachReengagement,
  unsubscribeCoachReengagementByToken,
} from "@/lib/marketing/reengagement";

describe("sequence constants", () => {
  it("has one due-day offset per step, day 3 first (no day-0 email)", () => {
    expect(COACH_REENGAGEMENT_STEP_OFFSET_DAYS).toHaveLength(COACH_REENGAGEMENT_STEP_COUNT);
    expect(COACH_REENGAGEMENT_STEP_OFFSET_DAYS).toEqual([3, 10, 21]);
  });
});

describe("enrollCoachReengagement", () => {
  it("inserts with ON CONFLICT(email) DO NOTHING and normalized fields", async () => {
    const db = mockD1Database();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });

    const result = await enrollCoachReengagement(db as never, {
      userId: "user-1",
      email: " Coach@Example.COM ",
      firstName: "  Jane ",
    });

    expect(result).toBe("enrolled");
    const sql = db.prepare.mock.calls[0][0] as string;
    expect(sql).toContain("INSERT INTO coach_reengagement_enrollments");
    expect(sql).toContain("ON CONFLICT(email) DO NOTHING");

    const args = db._stmt.bind.mock.calls[0];
    expect(args[1]).toBe("user-1");                    // applicant's profiles id
    expect(args[2]).toBe("coach@example.com");         // lowercased email
    expect(args[3]).toBe("Jane");                      // trimmed first name
    expect(args[4]).toMatch(/^[a-f0-9]{48}$/);         // stored unsub token
  });

  it("returns already_enrolled (and changes nothing) on a re-application", async () => {
    const db = mockD1Database();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });

    const result = await enrollCoachReengagement(db as never, {
      userId: "user-1",
      email: "coach@example.com",
    });

    expect(result).toBe("already_enrolled");
    // Exactly one statement — the conflict-tolerant insert. No UPDATE ever
    // touches an existing row (unsubscribed/completed applicants stay that way).
    expect(db.prepare).toHaveBeenCalledTimes(1);
  });

  it("stores null when no first name was captured", async () => {
    const db = mockD1Database();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });

    await enrollCoachReengagement(db as never, {
      userId: "user-1",
      email: "coach@example.com",
      firstName: "  ",
    });

    expect(db._stmt.bind.mock.calls[0][3]).toBeNull();
  });
});

describe("unsubscribeCoachReengagementByToken", () => {
  it("stamps unsubscribed_at (first timestamp wins) and returns the email", async () => {
    const db = mockD1Database();
    db._stmt.first.mockResolvedValue({ id: "enr-1", email: "coach@example.com" });

    const email = await unsubscribeCoachReengagementByToken(db as never, "a".repeat(48));

    expect(email).toBe("coach@example.com");
    const updateSql = db.prepare.mock.calls[1][0] as string;
    expect(updateSql).toContain("SET unsubscribed_at = COALESCE(unsubscribed_at, ?)");
    expect(db._stmt.bind.mock.calls[1][1]).toBe("enr-1");
  });

  it("returns null and writes nothing for an unknown token", async () => {
    const db = mockD1Database();
    db._stmt.first.mockResolvedValue(null);

    const email = await unsubscribeCoachReengagementByToken(db as never, "b".repeat(48));

    expect(email).toBeNull();
    expect(db._stmt.run).not.toHaveBeenCalled();
  });
});
