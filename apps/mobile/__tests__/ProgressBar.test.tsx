import { render } from "@testing-library/react-native";
import { ProgressBar } from "@/components/ProgressBar";

describe("<ProgressBar />", () => {
  it("clamps values below 0 to 0", () => {
    const { getByTestId } = render(<ProgressBar value={-0.5} testID="p" />);
    expect(getByTestId("p").props.accessibilityValue).toEqual({ min: 0, max: 1, now: 0 });
  });
  it("clamps values above 1 to 1", () => {
    const { getByTestId } = render(<ProgressBar value={2} testID="p" />);
    expect(getByTestId("p").props.accessibilityValue).toEqual({ min: 0, max: 1, now: 1 });
  });
  it("passes through valid 0..1 values", () => {
    const { getByTestId } = render(<ProgressBar value={0.42} testID="p" />);
    expect(getByTestId("p").props.accessibilityValue.now).toBeCloseTo(0.42);
  });
  it("exposes itself as a progressbar to a11y", () => {
    const { getByTestId } = render(<ProgressBar value={0.5} testID="p" />);
    expect(getByTestId("p").props.accessibilityRole).toBe("progressbar");
  });
});
