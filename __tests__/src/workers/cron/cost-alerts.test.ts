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
  type ArchiveHealth,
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
