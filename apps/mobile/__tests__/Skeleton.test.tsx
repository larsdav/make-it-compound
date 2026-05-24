/**
 * Skeleton — renders the expected number of rows, hides itself from
 * assistive tech, accepts custom width/height.
 */

import { render } from "@testing-library/react-native";
import { SkeletonBlock, SkeletonList, SkeletonRow, SkeletonCard } from "@/components/Skeleton";

describe("<SkeletonBlock />", () => {
  it("hides itself from accessibility", () => {
    const { UNSAFE_root } = render(<SkeletonBlock />);
    const view = UNSAFE_root.findByProps({ accessibilityElementsHidden: true });
    expect(view).toBeTruthy();
    expect(view.props.importantForAccessibility).toBe("no-hide-descendants");
  });
});

describe("<SkeletonRow />", () => {
  it("renders title + subtitle + trailing block (3 visual blocks)", () => {
    const { UNSAFE_root } = render(<SkeletonRow />);
    const blocks = UNSAFE_root.findAllByProps({ accessibilityElementsHidden: true });
    expect(blocks.length).toBe(3);
  });
});

describe("<SkeletonList />", () => {
  it("renders the configured number of rows", () => {
    const { UNSAFE_root } = render(<SkeletonList rows={4} />);
    // Each row has 3 blocks. 4 rows × 3 = 12.
    const blocks = UNSAFE_root.findAllByProps({ accessibilityElementsHidden: true });
    expect(blocks.length).toBe(12);
  });
  it("defaults to 6 rows when not specified", () => {
    const { UNSAFE_root } = render(<SkeletonList />);
    const blocks = UNSAFE_root.findAllByProps({ accessibilityElementsHidden: true });
    expect(blocks.length).toBe(18);
  });
});

describe("<SkeletonCard />", () => {
  it("renders label + N body lines", () => {
    const { UNSAFE_root } = render(<SkeletonCard lines={3} />);
    const blocks = UNSAFE_root.findAllByProps({ accessibilityElementsHidden: true });
    // 1 label + 3 body lines = 4 blocks.
    expect(blocks.length).toBe(4);
  });
});
