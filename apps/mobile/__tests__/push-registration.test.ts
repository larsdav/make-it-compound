/**
 * registerForPushNotifications — permission flow + token registration.
 *
 *   1. Real-device only (Device.isDevice === false → null, no work).
 *   2. Asks for permission when undetermined; bails when denied.
 *   3. Android: creates the default notification channel.
 *   4. Happy path: POSTs the token to /api/devices/register with platform.
 *   5. Network failure is swallowed (idempotent on next launch).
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

let isDevice                  = true;
const getPermissionsAsync     = jest.fn();
const requestPermissionsAsync = jest.fn();
const getDevicePushTokenAsync = jest.fn();
const setNotificationChannelAsync = jest.fn();
const setNotificationHandler  = jest.fn();

jest.mock("expo-device", () => ({ get isDevice() { return isDevice; } }));
jest.mock("expo-notifications", () => ({
  setNotificationHandler:   (...args: unknown[]) => setNotificationHandler(...args),
  getPermissionsAsync,
  requestPermissionsAsync,
  getDevicePushTokenAsync,
  setNotificationChannelAsync,
  AndroidImportance: { DEFAULT: 3 },
}));

let platform: "ios" | "android" = "ios";
jest.mock("react-native", () => ({
  Platform: { get OS() { return platform; } },
}));

// Mock the endpoints layer so we can observe what was POSTed.
const registerDeviceMock = jest.fn();
jest.mock("@/api/endpoints", () => ({
  registerDevice: (...args: unknown[]) => registerDeviceMock(...args),
}));

import { registerForPushNotifications } from "@/push/registration";

beforeEach(() => {
  jest.clearAllMocks();
  isDevice = true;
  platform = "ios";
  getPermissionsAsync.mockResolvedValue({ status: "granted" });
  requestPermissionsAsync.mockResolvedValue({ status: "granted" });
  getDevicePushTokenAsync.mockResolvedValue({ data: "fcm-token-abc" });
  registerDeviceMock.mockResolvedValue({ ok: true });
});

describe("registerForPushNotifications", () => {
  it("returns null on simulators (Device.isDevice === false)", async () => {
    isDevice = false;
    const out = await registerForPushNotifications({ appVersion: "1.0.0" });
    expect(out).toBeNull();
    expect(getPermissionsAsync).not.toHaveBeenCalled();
    expect(registerDeviceMock).not.toHaveBeenCalled();
  });

  it("requests permission when current status is undetermined", async () => {
    getPermissionsAsync.mockResolvedValue({ status: "undetermined" });
    await registerForPushNotifications({ appVersion: "1.0.0" });
    expect(requestPermissionsAsync).toHaveBeenCalled();
  });

  it("bails with null when permission is denied", async () => {
    getPermissionsAsync.mockResolvedValue({ status: "denied" });
    requestPermissionsAsync.mockResolvedValue({ status: "denied" });
    const out = await registerForPushNotifications({ appVersion: "1.0.0" });
    expect(out).toBeNull();
    expect(getDevicePushTokenAsync).not.toHaveBeenCalled();
    expect(registerDeviceMock).not.toHaveBeenCalled();
  });

  it("creates the Android default notification channel", async () => {
    platform = "android";
    await registerForPushNotifications({ appVersion: "1.0.0" });
    expect(setNotificationChannelAsync).toHaveBeenCalledWith(
      "default",
      expect.objectContaining({ name: "Default", importance: 3, lightColor: "#085041" }),
    );
  });

  it("does NOT touch notification channels on iOS", async () => {
    platform = "ios";
    await registerForPushNotifications({ appVersion: "1.0.0" });
    expect(setNotificationChannelAsync).not.toHaveBeenCalled();
  });

  it("POSTs the FCM token to /api/devices/register with platform + version", async () => {
    platform = "android";
    const out = await registerForPushNotifications({ appVersion: "1.2.3" });
    expect(out).toEqual({ token: "fcm-token-abc", platform: "android" });
    expect(registerDeviceMock).toHaveBeenCalledWith({
      platform:   "android",
      token:      "fcm-token-abc",
      appVersion: "1.2.3",
    });
  });

  it("returns the token even when the server registration fails (idempotent retry)", async () => {
    registerDeviceMock.mockRejectedValue(new Error("network down"));
    const out = await registerForPushNotifications({ appVersion: "1.0.0" });
    expect(out).toEqual({ token: "fcm-token-abc", platform: "ios" });
  });

  it("returns null when getDevicePushTokenAsync throws (no token = no registration)", async () => {
    getDevicePushTokenAsync.mockRejectedValue(new Error("no permission registered with APNs"));
    const out = await registerForPushNotifications({ appVersion: "1.0.0" });
    expect(out).toBeNull();
    expect(registerDeviceMock).not.toHaveBeenCalled();
  });
});
