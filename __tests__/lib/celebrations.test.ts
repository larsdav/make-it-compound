/**
 * goalCelebrationFor — the pure threshold decision behind the WS-4
 * goal-celebration notifications. The dedupe ids make double-fires
 * impossible downstream, but the decision itself must only trigger on
 * genuine upward crossings.
 */
import { goalCelebrationFor } from "@/lib/celebrations";

describe("goalCelebrationFor", () => {
  const TARGET = 10_000_00; // $10k

  it("fires 'completed' when the move crosses the target", () => {
    expect(goalCelebrationFor(9_999_00, 10_000_00, TARGET)).toBe("completed");
    expect(goalCelebrationFor(0, 10_000_00, TARGET)).toBe("completed");
    expect(goalCelebrationFor(4_000_00, 12_000_00, TARGET)).toBe("completed");
  });

  it("fires 'halfway' when the move crosses 50% without completing", () => {
    expect(goalCelebrationFor(4_999_00, 5_000_00, TARGET)).toBe("halfway");
    expect(goalCelebrationFor(0, 5_000_00, TARGET)).toBe("halfway");
    expect(goalCelebrationFor(0, 9_999_00, TARGET)).toBe("halfway");
  });

  it("prefers 'completed' over 'halfway' when one move crosses both", () => {
    expect(goalCelebrationFor(0, TARGET, TARGET)).toBe("completed");
  });

  it("returns null when nothing new is crossed", () => {
    expect(goalCelebrationFor(5_000_00, 6_000_00, TARGET)).toBeNull(); // already past half
    expect(goalCelebrationFor(1_000_00, 2_000_00, TARGET)).toBeNull(); // below half
    expect(goalCelebrationFor(10_000_00, 11_000_00, TARGET)).toBeNull(); // already complete
  });

  it("returns null on downward moves (withdrawals never celebrate)", () => {
    expect(goalCelebrationFor(10_000_00, 9_000_00, TARGET)).toBeNull();
    expect(goalCelebrationFor(6_000_00, 4_000_00, TARGET)).toBeNull();
  });

  it("returns null for zero/negative targets", () => {
    expect(goalCelebrationFor(0, 100_00, 0)).toBeNull();
    expect(goalCelebrationFor(0, 100_00, -5)).toBeNull();
  });
});
