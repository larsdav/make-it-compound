/**
 * OfflineBanner — visible/hidden state from expo-network polling.
 */

import { act, render, screen } from "@testing-library/react-native";

const mockGetNetworkStateAsync = jest.fn();
jest.mock("expo-network", () => ({
  getNetworkStateAsync: (...args: unknown[]) => mockGetNetworkStateAsync(...args),
}));

import { OfflineBanner } from "@/components/OfflineBanner";

beforeEach(() => {
  jest.useFakeTimers();
  mockGetNetworkStateAsync.mockReset();
});

afterEach(() => {
  jest.useRealTimers();
});

describe("<OfflineBanner />", () => {
  it("renders the banner element (translateY animation hides it visually when online)", async () => {
    mockGetNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
    render(<OfflineBanner />);
    expect(screen.getByTestId("offline-banner")).toBeTruthy();
    // pointerEvents = "none" when online — invisible to touches.
    expect(screen.getByTestId("offline-banner").props.pointerEvents).toBe("none");
  });

  it("flips to interactive when expo-network reports offline", async () => {
    mockGetNetworkStateAsync.mockResolvedValue({ isConnected: false, isInternetReachable: false });
    render(<OfflineBanner />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByTestId("offline-banner").props.pointerEvents).toBe("auto");
  });

  it("treats mockGetNetworkStateAsync throwing as online (Android-emulator quirk)", async () => {
    mockGetNetworkStateAsync.mockRejectedValue(new Error("no network module"));
    render(<OfflineBanner />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByTestId("offline-banner").props.pointerEvents).toBe("none");
  });
});
