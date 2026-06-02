import { render } from "@testing-library/react-native";
import { ProgressBar } from "@/components/ProgressBar";

describe("<ProgressBar />", () => {
  // accessibilityValue is exposed as an integer percentage (0..100), not a
  // 0..1 fraction — Fabric types now/min/max as native integers.
  it("clamps values below 0 to 0", () => {
    const { getByTestId } = render(<ProgressBar value={-0.5} testID="p" />);
    expect(getByTestId("p").props.accessibilityValue).toEqual({ min: 0, max: 100, now: 0 });
  });
  it("clamps values above 1 to 100", () => {
    const { getByTestId } = render(<ProgressBar value={2} testID="p" />);
    expect(getByTestId("p").props.accessibilityValue).toEqual({ min: 0, max: 100, now: 100 });
  });
  it("exposes valid 0..1 values as an integer percentage", () => {
    const { getByTestId } = render(<ProgressBar value={0.42} testID="p" />);
    expect(getByTestId("p").props.accessibilityValue.now).toBe(42);
  });
  it("exposes itself as a progressbar to a11y", () => {
    const { getByTestId } = render(<ProgressBar value={0.5} testID="p" />);
    expect(getByTestId("p").props.accessibilityRole).toBe("progressbar");
  });
});
