/**
 * ErrorBoundary — catches render throws, shows recovery UI, retry works.
 */

import { fireEvent, render } from "@testing-library/react-native";
import { Text } from "react-native";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import * as sentryModule from "@/observability/sentry";

jest.mock("@/observability/sentry", () => ({ captureException: jest.fn() }));

function Bomb({ explode }: { explode: boolean }): React.ReactElement {
  if (explode) throw new Error("kaboom");
  return <Text>Safe content</Text>;
}

describe("<ErrorBoundary />", () => {
  it("passes children through when nothing throws", () => {
    const { getByText, queryByTestId } = render(
      <ErrorBoundary><Bomb explode={false} /></ErrorBoundary>,
    );
    expect(getByText("Safe content")).toBeTruthy();
    expect(queryByTestId("error-boundary-screen")).toBeNull();
  });

  it("renders the recovery screen when a child throws", () => {
    // React logs to console.error on caught errors — silence to keep
    // test output clean.
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    const { getByTestId } = render(
      <ErrorBoundary><Bomb explode /></ErrorBoundary>,
    );
    expect(getByTestId("error-boundary-screen")).toBeTruthy();
    spy.mockRestore();
  });

  it("Try again button resets the error state", () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    let bomb = true;
    const Wrapper = () => <ErrorBoundary><Bomb explode={bomb} /></ErrorBoundary>;
    const { getByTestId, queryByTestId, rerender } = render(<Wrapper />);
    expect(getByTestId("error-boundary-screen")).toBeTruthy();
    bomb = false;
    fireEvent.press(getByTestId("error-boundary-retry"));
    rerender(<Wrapper />);
    expect(queryByTestId("error-boundary-screen")).toBeNull();
    spy.mockRestore();
  });

  it("forwards thrown errors to captureException", () => {
    const captureException = sentryModule.captureException as jest.Mock;
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    render(<ErrorBoundary><Bomb explode /></ErrorBoundary>);
    expect(captureException).toHaveBeenCalled();
    spy.mockRestore();
  });
});
