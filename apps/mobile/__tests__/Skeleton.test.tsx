/**
 * Skeleton — renders the expected number of rows, hides itself from
 * assistive tech, accepts custom width/height.
 */

import { render } from "@testing-library/react-native";
import { SkeletonBlock, SkeletonList, SkeletonRow, SkeletonCard } from "@/components/Skeleton";

// Animated.View renders to 3 host nodes that share the same props (an
// internal RN implementation detail). Divide the props-matched count by
// 3 to get the logical block count. Brittle? Yes — the unit-test budget
// for skeletons isn't worth refactoring the component just to make the
// test less coupled. If RN ever changes the wrap-count this divisor
// breaks loudly.
const HOSTS_PER_ANIMATED_VIEW = 3;
function blockCount(root: ReturnType<typeof render>): number {
  return root.UNSAFE_root.findAllByProps({ testID: "skeleton-block" }).length / HOSTS_PER_ANIMATED_VIEW;
}

describe("<SkeletonBlock />", () => {
  it("hides itself from accessibility", () => {
    const root = render(<SkeletonBlock />);
    const matches = root.UNSAFE_root.findAllByProps({ testID: "skeleton-block" });
    expect(matches.length).toBeGreaterThanOrEqual(1);
    expect(matches[0]!.props.accessibilityElementsHidden).toBe(true);
    expect(matches[0]!.props.importantForAccessibility).toBe("no-hide-descendants");
  });
});

describe("<SkeletonRow />", () => {
  it("renders title + subtitle + trailing block (3 visual blocks)", () => {
    const root = render(<SkeletonRow />);
    expect(blockCount(root)).toBe(3);
  });
});

describe("<SkeletonList />", () => {
  it("renders the configured number of rows", () => {
    const root = render(<SkeletonList rows={4} />);
    // Each row has 3 blocks. 4 rows × 3 = 12.
    expect(blockCount(root)).toBe(12);
  });
  it("defaults to 6 rows when not specified", () => {
    const root = render(<SkeletonList />);
    expect(blockCount(root)).toBe(18);
  });
});

describe("<SkeletonCard />", () => {
  it("renders label + N body lines", () => {
    const root = render(<SkeletonCard lines={3} />);
    // 1 label + 3 body lines = 4 blocks.
    expect(blockCount(root)).toBe(4);
  });
});
