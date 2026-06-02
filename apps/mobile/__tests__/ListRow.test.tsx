import { fireEvent, render } from "@testing-library/react-native";
import { Text } from "react-native";
import { ListRow } from "@/components/ListRow";

describe("<ListRow />", () => {
  it("renders title + subtitle", () => {
    const { getByText } = render(<ListRow title="Hello" subtitle="World" />);
    expect(getByText("Hello")).toBeTruthy();
    expect(getByText("World")).toBeTruthy();
  });

  it("renders a chevron when chevron prop is true", () => {
    // The chevron is an Ionicons glyph; the test mock surfaces its name.
    const { getByText } = render(<ListRow title="X" chevron />);
    expect(getByText("chevron-forward")).toBeTruthy();
  });

  it("does not render a chevron by default", () => {
    const { queryByText } = render(<ListRow title="X" />);
    expect(queryByText("chevron-forward")).toBeNull();
  });

  it("renders custom right slot", () => {
    const { getByText } = render(<ListRow title="X" right={<Text>RIGHT</Text>} />);
    expect(getByText("RIGHT")).toBeTruthy();
  });

  it("fires onPress when row is tappable", () => {
    const onPress = jest.fn();
    const { getByTestId } = render(<ListRow title="X" onPress={onPress} testID="r" />);
    fireEvent.press(getByTestId("r"));
    expect(onPress).toHaveBeenCalled();
  });

  it("is not pressable when onPress is omitted (testID only attaches to the Pressable wrapper)", () => {
    const { queryByTestId } = render(<ListRow title="X" testID="r" />);
    // ListRow without onPress returns just the content View, no
    // Pressable wrapper that would receive the testID.
    expect(queryByTestId("r")).toBeNull();
  });
});
