/**
 * ToastHost — listens to imperative toast.* calls, renders, auto-dismisses.
 */

import { act, render, screen } from "@testing-library/react-native";
import { ToastHost, toast } from "@/components/Toast";

jest.useFakeTimers();

describe("<ToastHost /> + toast.*", () => {
  it("shows success messages", () => {
    render(<ToastHost />);
    act(() => { toast.success("All saved"); });
    expect(screen.getByText("All saved")).toBeTruthy();
  });

  it("auto-dismisses after ~3s", () => {
    render(<ToastHost />);
    act(() => { toast.info("Hi"); });
    expect(screen.queryByText("Hi")).toBeTruthy();
    act(() => { jest.advanceTimersByTime(3_500); });
    expect(screen.queryByText("Hi")).toBeNull();
  });

  it("replaces the previous toast when a new one fires", () => {
    render(<ToastHost />);
    act(() => { toast.error("First"); });
    expect(screen.queryByText("First")).toBeTruthy();
    act(() => { toast.success("Second"); });
    expect(screen.queryByText("First")).toBeNull();
    expect(screen.queryByText("Second")).toBeTruthy();
  });
});
