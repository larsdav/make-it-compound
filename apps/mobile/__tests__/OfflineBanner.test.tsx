/**
 * OfflineBanner — visible/hidden state from expo-network polling.
 */

import { act, render, screen } from "@testing-library/react-native";

const getNetworkStateAsync = jest.fn();
jest.mock("expo-network", () => ({
  getNetworkStateAsync: (...args: unknown[]) => getNetworkStateAsync(...args),
}));

import { OfflineBanner } from "@/components/OfflineBanner";

beforeEach(() => {
  jest.useFakeTimers();
  getNetworkStateAsync.mockReset();
});

afterEach(() => {
  jest.useRealTimers();
});

describe("<OfflineBanner />", () => {
  it("renders the banner element (translateY animation hides it visually when online)", async () => {
    getNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
    render(<OfflineBanner />);
    expect(screen.getByTestId("offline-banner")).toBeTruthy();
    // pointerEvents = "none" when online — invisible to touches.
    expect(screen.getByTestId("offline-banner").props.pointerEvents).toBe("none");
  });

  it("flips to interactive when expo-network reports offline", async () => {
    getNetworkStateAsync.mockResolvedValue({ isConnected: false, isInternetReachable: false });
    render(<OfflineBanner />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByTestId("offline-banner").props.pointerEvents).toBe("auto");
  });

  it("treats getNetworkStateAsync throwing as online (Android-emulator quirk)", async () => {
    getNetworkStateAsync.mockRejectedValue(new Error("no network module"));
    render(<OfflineBanner />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByTestId("offline-banner").props.pointerEvents).toBe("none");
  });
});
