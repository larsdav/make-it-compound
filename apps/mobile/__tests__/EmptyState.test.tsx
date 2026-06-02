import { fireEvent, render } from "@testing-library/react-native";
import { EmptyState } from "@/components/EmptyState";

describe("<EmptyState />", () => {
  it("renders title + body", () => {
    const { getByText } = render(<EmptyState title="Nothing yet" body="Try adding one." />);
    expect(getByText("Nothing yet")).toBeTruthy();
    expect(getByText("Try adding one.")).toBeTruthy();
  });

  it("renders without a body", () => {
    const { queryByText, getByText } = render(<EmptyState title="No items" />);
    expect(getByText("No items")).toBeTruthy();
    expect(queryByText("Try adding one.")).toBeNull();
  });

  it("renders a CTA button when ctaLabel + onCtaPress are provided", () => {
    const onPress = jest.fn();
    const { getByText } = render(
      <EmptyState title="Empty" ctaLabel="Add one" onCtaPress={onPress} />,
    );
    fireEvent.press(getByText("Add one"));
    expect(onPress).toHaveBeenCalled();
  });

  it("does not render a CTA when ctaLabel is omitted", () => {
    const { queryByText } = render(<EmptyState title="Empty" />);
    expect(queryByText("Add one")).toBeNull();
  });
});
