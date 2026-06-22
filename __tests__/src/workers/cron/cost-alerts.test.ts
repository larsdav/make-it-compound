/**
 * Tests for the archive-stall detector in src/workers/cron/cost-alerts.ts.
 *
 * evaluateArchiveHealth is the pure core of checkArchiveStall: it turns the
 * `metrics:archiveHealth` KV record (written nightly by archiveOldTransactions
 * in daily.ts) into an ok / stalled / stale verdict. The thresholds it pins:
 *   • stalled at 2+ consecutive zero-progress nights with a backlog
 *   • stale at 48h+ since the record was last written
 *   • a missing record is OK (heartbeat check owns "cron not running")
 */

import {
  evaluateArchiveHealth,
  evaluateReaperHealth,
  type ArchiveHealth,
  type ReaperHealth,
} from "@/src/workers/cron/cost-alerts";

const NOW = new Date("2026-06-11T12:00:00Z");

function health(overrides: Partial<ArchiveHealth> = {}): ArchiveHealth {
  return {
    stalledDays:     0,
    groupsProcessed: 3,
    rowsArchived:    240,
    groupsRemaining: 0,
    at:              "2026-06-11T02:00:00Z", // 10h ago — fresh
    ...overrides,
  };
}

describe("evaluateArchiveHealth", () => {
  it("returns ok when no record exists (fresh env / heartbeat's job)", () => {
    expect(evaluateArchiveHealth(null, NOW)).toBe("ok");
  });

  it("returns ok for a fresh record with progress", () => {
    expect(evaluateArchiveHealth(health(), NOW)).toBe("ok");
  });

  it("returns ok for a fresh record with nothing to archive", () => {
    expect(
      evaluateArchiveHealth(
        health({ groupsProcessed: 0, rowsArchived: 0, groupsRemaining: 0 }),
        NOW,
      ),
    ).toBe("ok");
  });

  it("tolerates a single stalled night (transient failure)", () => {
    expect(
      evaluateArchiveHealth(health({ stalledDays: 1, groupsRemaining: 12 }), NOW),
    ).toBe("ok");
  });

  it("returns stalled at 2 consecutive stalled nights", () => {
    expect(
      evaluateArchiveHealth(health({ stalledDays: 2, groupsRemaining: 12 }), NOW),
    ).toBe("stalled");
  });

  it("returns stale when the record is 48h+ old (archival crashing pre-write)", () => {
    expect(
      evaluateArchiveHealth(health({ at: "2026-06-09T02:00:00Z" }), NOW),
    ).toBe("stale");
  });

  it("prefers stale over stalled — an old counter is not current evidence", () => {
    expect(
      evaluateArchiveHealth(
        health({ stalledDays: 5, at: "2026-06-01T02:00:00Z" }),
        NOW,
      ),
    ).toBe("stale");
  });

  it("a record just under 48h old is not yet stale", () => {
    expect(
      evaluateArchiveHealth(health({ at: "2026-06-09T13:00:00Z" }), NOW), // 47h
    ).toBe("ok");
  });
});

function reaper(overrides: Partial<ReaperHealth> = {}): ReaperHealth {
  return {
    scanned: 4,
    skipped: 2,
    warned:  1,
    revoked: 1,
    failed:  0,
    at:      "2026-06-11T09:00:00Z", // 3h ago — fresh
    ...overrides,
  };
}

describe("evaluateReaperHealth", () => {
  it("returns ok when no record exists (fresh env / heartbeat's job)", () => {
    expect(evaluateReaperHealth(null, NOW)).toBe("ok");
  });

  it("returns ok for a fresh, clean run", () => {
    expect(evaluateReaperHealth(reaper(), NOW)).toBe("ok");
  });

  it("returns ok for a fresh run that revoked and warned with no failures", () => {
    expect(
      evaluateReaperHealth(reaper({ revoked: 7, warned: 3, failed: 0 }), NOW),
    ).toBe("ok");
  });

  it("returns failing when the last run reported revoke failures", () => {
    expect(evaluateReaperHealth(reaper({ failed: 2 }), NOW)).toBe("failing");
  });

  it("returns stale when the record is 48h+ old (daily dispatch broken)", () => {
    expect(
      evaluateReaperHealth(reaper({ at: "2026-06-09T09:00:00Z" }), NOW), // 51h
    ).toBe("stale");
  });

  it("prefers stale over failing — an old failure count is not current evidence", () => {
    expect(
      evaluateReaperHealth(reaper({ failed: 5, at: "2026-06-01T09:00:00Z" }), NOW),
    ).toBe("stale");
  });

  it("a record just under 48h old is not yet stale", () => {
    expect(
      evaluateReaperHealth(reaper({ at: "2026-06-09T13:00:00Z" }), NOW), // 47h
    ).toBe("ok");
  });
});
