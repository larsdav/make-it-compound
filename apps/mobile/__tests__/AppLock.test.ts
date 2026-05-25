/**
 * AppLock — enable/disable persisted in SecureStore; biometric checks
 * gated on hardware availability + enrollment.
 *
 * Variable-naming note: jest.mock factories are hoisted above imports
 * and only allow references to identifiers prefixed with `mock` (case
 * insensitive). Every shared spy below uses that prefix so the factories
 * can forward calls to them.
 */

const mockSetItemAsync     = jest.fn();
const mockGetItemAsync     = jest.fn();
const mockDeleteItemAsync  = jest.fn();
const mockHasHardwareAsync = jest.fn();
const mockIsEnrolledAsync  = jest.fn();
const mockAuthenticateAsync = jest.fn();

jest.mock("expo-secure-store", () => ({
  setItemAsync:    (...args: unknown[]) => mockSetItemAsync(...args),
  getItemAsync:    (...args: unknown[]) => mockGetItemAsync(...args),
  deleteItemAsync: (...args: unknown[]) => mockDeleteItemAsync(...args),
}));
jest.mock("expo-local-authentication", () => ({
  hasHardwareAsync:  (...args: unknown[]) => mockHasHardwareAsync(...args),
  isEnrolledAsync:   (...args: unknown[]) => mockIsEnrolledAsync(...args),
  authenticateAsync: (...args: unknown[]) => mockAuthenticateAsync(...args),
}));

import { isLockEnabled, setLockEnabled, biometricAvailable, authenticate } from "@/auth/AppLock";

beforeEach(() => {
  jest.clearAllMocks();
});

describe("isLockEnabled / setLockEnabled", () => {
  it("returns false when no value is stored", async () => {
    mockGetItemAsync.mockResolvedValue(null);
    expect(await isLockEnabled()).toBe(false);
  });
  it("returns true when SecureStore has '1'", async () => {
    mockGetItemAsync.mockResolvedValue("1");
    expect(await isLockEnabled()).toBe(true);
  });
  it("never throws on SecureStore failure", async () => {
    mockGetItemAsync.mockRejectedValue(new Error("denied"));
    expect(await isLockEnabled()).toBe(false);
  });

  it("setLockEnabled(true) writes '1'", async () => {
    mockSetItemAsync.mockResolvedValue(undefined);
    await setLockEnabled(true);
    expect(mockSetItemAsync).toHaveBeenCalledWith(expect.any(String), "1");
    expect(mockDeleteItemAsync).not.toHaveBeenCalled();
  });
  it("setLockEnabled(false) deletes the key", async () => {
    mockDeleteItemAsync.mockResolvedValue(undefined);
    await setLockEnabled(false);
    expect(mockDeleteItemAsync).toHaveBeenCalled();
    expect(mockSetItemAsync).not.toHaveBeenCalled();
  });
});

describe("biometricAvailable", () => {
  it("returns no_hardware when device has no biometric sensor", async () => {
    mockHasHardwareAsync.mockResolvedValue(false);
    expect(await biometricAvailable()).toEqual({ available: false, reason: "no_hardware" });
  });
  it("returns not_enrolled when hardware exists but nothing enrolled", async () => {
    mockHasHardwareAsync.mockResolvedValue(true);
    mockIsEnrolledAsync.mockResolvedValue(false);
    expect(await biometricAvailable()).toEqual({ available: false, reason: "not_enrolled" });
  });
  it("returns available:true when both checks pass", async () => {
    mockHasHardwareAsync.mockResolvedValue(true);
    mockIsEnrolledAsync.mockResolvedValue(true);
    expect(await biometricAvailable()).toEqual({ available: true });
  });
});

describe("authenticate", () => {
  it("returns false immediately when biometric is unavailable", async () => {
    mockHasHardwareAsync.mockResolvedValue(false);
    expect(await authenticate()).toBe(false);
    expect(mockAuthenticateAsync).not.toHaveBeenCalled();
  });
  it("returns true on successful biometric prompt", async () => {
    mockHasHardwareAsync.mockResolvedValue(true);
    mockIsEnrolledAsync.mockResolvedValue(true);
    mockAuthenticateAsync.mockResolvedValue({ success: true });
    expect(await authenticate()).toBe(true);
  });
  it("returns false on cancelled prompt", async () => {
    mockHasHardwareAsync.mockResolvedValue(true);
    mockIsEnrolledAsync.mockResolvedValue(true);
    mockAuthenticateAsync.mockResolvedValue({ success: false });
    expect(await authenticate()).toBe(false);
  });
});
