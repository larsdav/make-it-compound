/**
 * AppLock — enable/disable persisted in SecureStore; biometric checks
 * gated on hardware availability + enrollment.
 */

const setItemAsync   = jest.fn();
const getItemAsync   = jest.fn();
const deleteItemAsync = jest.fn();
const hasHardwareAsync = jest.fn();
const isEnrolledAsync  = jest.fn();
const authenticateAsync = jest.fn();

jest.mock("expo-secure-store", () => ({
  setItemAsync:   (...args: unknown[]) => setItemAsync(...args),
  getItemAsync:   (...args: unknown[]) => getItemAsync(...args),
  deleteItemAsync: (...args: unknown[]) => deleteItemAsync(...args),
}));
jest.mock("expo-local-authentication", () => ({
  hasHardwareAsync:   (...args: unknown[]) => hasHardwareAsync(...args),
  isEnrolledAsync:    (...args: unknown[]) => isEnrolledAsync(...args),
  authenticateAsync:  (...args: unknown[]) => authenticateAsync(...args),
}));

import { isLockEnabled, setLockEnabled, biometricAvailable, authenticate } from "@/auth/AppLock";

beforeEach(() => {
  jest.clearAllMocks();
});

describe("isLockEnabled / setLockEnabled", () => {
  it("returns false when no value is stored", async () => {
    getItemAsync.mockResolvedValue(null);
    expect(await isLockEnabled()).toBe(false);
  });
  it("returns true when SecureStore has '1'", async () => {
    getItemAsync.mockResolvedValue("1");
    expect(await isLockEnabled()).toBe(true);
  });
  it("never throws on SecureStore failure", async () => {
    getItemAsync.mockRejectedValue(new Error("denied"));
    expect(await isLockEnabled()).toBe(false);
  });

  it("setLockEnabled(true) writes '1'", async () => {
    setItemAsync.mockResolvedValue(undefined);
    await setLockEnabled(true);
    expect(setItemAsync).toHaveBeenCalledWith(expect.any(String), "1");
    expect(deleteItemAsync).not.toHaveBeenCalled();
  });
  it("setLockEnabled(false) deletes the key", async () => {
    deleteItemAsync.mockResolvedValue(undefined);
    await setLockEnabled(false);
    expect(deleteItemAsync).toHaveBeenCalled();
    expect(setItemAsync).not.toHaveBeenCalled();
  });
});

describe("biometricAvailable", () => {
  it("returns no_hardware when device has no biometric sensor", async () => {
    hasHardwareAsync.mockResolvedValue(false);
    expect(await biometricAvailable()).toEqual({ available: false, reason: "no_hardware" });
  });
  it("returns not_enrolled when hardware exists but nothing enrolled", async () => {
    hasHardwareAsync.mockResolvedValue(true);
    isEnrolledAsync.mockResolvedValue(false);
    expect(await biometricAvailable()).toEqual({ available: false, reason: "not_enrolled" });
  });
  it("returns available:true when both checks pass", async () => {
    hasHardwareAsync.mockResolvedValue(true);
    isEnrolledAsync.mockResolvedValue(true);
    expect(await biometricAvailable()).toEqual({ available: true });
  });
});

describe("authenticate", () => {
  it("returns false immediately when biometric is unavailable", async () => {
    hasHardwareAsync.mockResolvedValue(false);
    expect(await authenticate()).toBe(false);
    expect(authenticateAsync).not.toHaveBeenCalled();
  });
  it("returns true on successful biometric prompt", async () => {
    hasHardwareAsync.mockResolvedValue(true);
    isEnrolledAsync.mockResolvedValue(true);
    authenticateAsync.mockResolvedValue({ success: true });
    expect(await authenticate()).toBe(true);
  });
  it("returns false on cancelled prompt", async () => {
    hasHardwareAsync.mockResolvedValue(true);
    isEnrolledAsync.mockResolvedValue(true);
    authenticateAsync.mockResolvedValue({ success: false });
    expect(await authenticate()).toBe(false);
  });
});
