/**
 * registerForPushNotifications — permission flow + token registration.
 *
 *   1. Real-device only (Device.isDevice === false → null, no work).
 *   2. Asks for permission when undetermined; bails when denied.
 *   3. Android: creates the default notification channel.
 *   4. Happy path: POSTs the token to /api/devices/register with platform.
 *   5. Network failure is swallowed (idempotent on next launch).
 *
 * Variable-naming: every shared spy/mutable state used inside a
 * jest.mock factory carries a `mock` prefix to escape jest's
 * out-of-scope guard during factory hoisting.
 */

jest.mock("expo-constants", () => ({
  __esModule: true,
  default: { expoConfig: { extra: {
    apiBaseUrl: "https://test", supabaseUrl: "https://x.supabase.co", supabaseAnonKey: "k",
  } } },
}));
jest.mock("react-native-url-polyfill/auto", () => ({}));
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true, default: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() },
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn(),
}));
jest.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getSession: jest.fn().mockResolvedValue({ data: { session: { access_token: "t" } } }) } }),
}));

let mockIsDevice = true;
const mockGetPermissionsAsync         = jest.fn();
const mockRequestPermissionsAsync     = jest.fn();
const mockGetDevicePushTokenAsync     = jest.fn();
const mockSetNotificationChannelAsync = jest.fn();
const mockSetNotificationHandler      = jest.fn();

jest.mock("expo-device", () => ({ get isDevice() { return mockIsDevice; } }));
jest.mock("expo-notifications", () => ({
  setNotificationHandler:      (...args: unknown[]) => mockSetNotificationHandler(...args),
  getPermissionsAsync:         (...args: unknown[]) => mockGetPermissionsAsync(...args),
  requestPermissionsAsync:     (...args: unknown[]) => mockRequestPermissionsAsync(...args),
  getDevicePushTokenAsync:     (...args: unknown[]) => mockGetDevicePushTokenAsync(...args),
  setNotificationChannelAsync: (...args: unknown[]) => mockSetNotificationChannelAsync(...args),
  AndroidImportance: { DEFAULT: 3 },
}));

let mockPlatform: "ios" | "android" = "ios";
jest.mock("react-native", () => ({
  Platform: { get OS() { return mockPlatform; } },
}));

const mockRegisterDevice = jest.fn();
jest.mock("@/api/endpoints", () => ({
  registerDevice: (...args: unknown[]) => mockRegisterDevice(...args),
}));

import { registerForPushNotifications } from "@/push/registration";

beforeEach(() => {
  jest.clearAllMocks();
  mockIsDevice = true;
  mockPlatform = "ios";
  mockGetPermissionsAsync.mockResolvedValue({ status: "granted" });
  mockRequestPermissionsAsync.mockResolvedValue({ status: "granted" });
  mockGetDevicePushTokenAsync.mockResolvedValue({ data: "fcm-token-abc" });
  mockRegisterDevice.mockResolvedValue({ ok: true });
});

describe("registerForPushNotifications", () => {
  it("returns null on simulators (Device.isDevice === false)", async () => {
    mockIsDevice = false;
    const out = await registerForPushNotifications({ appVersion: "1.0.0" });
    expect(out).toBeNull();
    expect(mockGetPermissionsAsync).not.toHaveBeenCalled();
    expect(mockRegisterDevice).not.toHaveBeenCalled();
  });

  it("requests permission when current status is undetermined", async () => {
    mockGetPermissionsAsync.mockResolvedValue({ status: "undetermined" });
    await registerForPushNotifications({ appVersion: "1.0.0" });
    expect(mockRequestPermissionsAsync).toHaveBeenCalled();
  });

  it("bails with null when permission is denied", async () => {
    mockGetPermissionsAsync.mockResolvedValue({ status: "denied" });
    mockRequestPermissionsAsync.mockResolvedValue({ status: "denied" });
    const out = await registerForPushNotifications({ appVersion: "1.0.0" });
    expect(out).toBeNull();
    expect(mockGetDevicePushTokenAsync).not.toHaveBeenCalled();
    expect(mockRegisterDevice).not.toHaveBeenCalled();
  });

  it("creates the Android default notification channel", async () => {
    mockPlatform = "android";
    await registerForPushNotifications({ appVersion: "1.0.0" });
    expect(mockSetNotificationChannelAsync).toHaveBeenCalledWith(
      "default",
      expect.objectContaining({ name: "Default", importance: 3, lightColor: "#085041" }),
    );
  });

  it("does NOT touch notification channels on iOS", async () => {
    mockPlatform = "ios";
    await registerForPushNotifications({ appVersion: "1.0.0" });
    expect(mockSetNotificationChannelAsync).not.toHaveBeenCalled();
  });

  it("POSTs the FCM token to /api/devices/register with platform + version", async () => {
    mockPlatform = "android";
    const out = await registerForPushNotifications({ appVersion: "1.2.3" });
    expect(out).toEqual({ token: "fcm-token-abc", platform: "android" });
    expect(mockRegisterDevice).toHaveBeenCalledWith({
      platform:   "android",
      token:      "fcm-token-abc",
      appVersion: "1.2.3",
    });
  });

  it("returns the token even when the server registration fails (idempotent retry)", async () => {
    mockRegisterDevice.mockRejectedValue(new Error("network down"));
    const out = await registerForPushNotifications({ appVersion: "1.0.0" });
    expect(out).toEqual({ token: "fcm-token-abc", platform: "ios" });
  });

  it("returns null when getDevicePushTokenAsync throws (no token = no registration)", async () => {
    mockGetDevicePushTokenAsync.mockRejectedValue(new Error("no permission registered with APNs"));
    const out = await registerForPushNotifications({ appVersion: "1.0.0" });
    expect(out).toBeNull();
    expect(mockRegisterDevice).not.toHaveBeenCalled();
  });
});
