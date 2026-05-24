/**
 * Button — interaction + state behaviors. Pure RN component, no
 * Supabase / API mocks needed.
 */

import { fireEvent, render } from "@testing-library/react-native";
import { Button } from "@/components/Button";

describe("<Button />", () => {
  it("fires onPress when tapped", () => {
    const onPress = jest.fn();
    const { getByTestId } = render(<Button label="Save" onPress={onPress} testID="b" />);
    fireEvent.press(getByTestId("b"));
    expect(onPress).toHaveBeenCalled();
  });

  it("does NOT fire onPress when disabled", () => {
    const onPress = jest.fn();
    const { getByTestId } = render(<Button label="Save" disabled onPress={onPress} testID="b" />);
    fireEvent.press(getByTestId("b"));
    expect(onPress).not.toHaveBeenCalled();
  });

  it("does NOT fire onPress while loading", () => {
    const onPress = jest.fn();
    const { getByTestId } = render(<Button label="Save" loading onPress={onPress} testID="b" />);
    fireEvent.press(getByTestId("b"));
    expect(onPress).not.toHaveBeenCalled();
  });

  it("hides the label while loading and exposes busy state to assistive tech", () => {
    const { queryByText, getByTestId } = render(
      <Button label="Save" loading testID="b" />,
    );
    expect(queryByText("Save")).toBeNull();
    expect(getByTestId("b").props.accessibilityState).toMatchObject({ busy: true, disabled: true });
  });

  it("renders the label when not loading", () => {
    const { getByText } = render(<Button label="Submit" testID="b" />);
    expect(getByText("Submit")).toBeTruthy();
  });
});
