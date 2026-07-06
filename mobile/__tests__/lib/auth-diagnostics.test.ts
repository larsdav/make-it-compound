/**
 * The auth `debug` diagnostic (lib/auth-diagnostics.ts) must (1) fire on the
 * decisive session-drop lines with the error's scalar reason, (2) STAY SILENT
 * on transient/retryable lines that keep the session, (3) STAY SILENT on the
 * `'session is not valid'` line a signed-out cold start emits (auth-js logs it
 * even when storage held nothing — the 2026-07-06 Sentry-flood regression),
 * and (4) NEVER capture a token-bearing debug arg — auth-js routes the full
 * session blob through the same debug hook on other lines.
 *
 * The hook keeps one bit of state (did the preceding "session from storage"
 * line carry a blob?), so every validity-line test replays its own preceding
 * load line, exactly as auth-js emits them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { authDebug } from "../../lib/auth-diagnostics";

const captureMessage = vi.fn();
vi.mock("@sentry/react-native", () => ({ captureMessage: (...a: unknown[]) => captureMessage(...a) }));

// __DEV__ is injected by Metro at runtime; authDebug reads it at call-time, so
// defining it here (before the tests run) is sufficient.
// @ts-expect-error -- not in the RN type surface under vitest
globalThis.__DEV__ = false;

const SESSION_BLOB = {
  access_token: "SECRET.JWT.A",
  refresh_token: "SECRET-REFRESH",
  user: { id: "u1" },
};

beforeEach(() => captureMessage.mockClear());
afterEach(() => vi.restoreAllMocks());

describe("authDebug", () => {
  it("captures a non-retryable refresh rejection with code + status", () => {
    authDebug(
      "GoTrueClient@0 (2.108.1)",
      "#_recoverAndRefresh()",
      "refresh failed with a non-retryable error, removing the session",
      { code: "refresh_token_not_found", status: 400, name: "AuthApiError", message: "Invalid Refresh Token: Refresh Token Not Found" },
    );
    expect(captureMessage).toHaveBeenCalledTimes(1);
    expect(captureMessage).toHaveBeenCalledWith(
      "auth_session_dropped",
      expect.objectContaining({
        level: "warning",
        tags: { auth_drop_code: "refresh_token_not_found", auth_drop_status: "400" },
      }),
    );
  });

  it("captures an invalid/partial stored blob (the chunk-loss failure mode)", () => {
    // auth-js logs the blob-bearing load line, then the verdict.
    authDebug("GoTrueClient@0", "#getSession()", "session from storage", { access_token: "SECRET.JWT.A" });
    authDebug("GoTrueClient@0", "#getSession()", "session from storage is not valid");
    expect(captureMessage).toHaveBeenCalledTimes(1);
    expect(captureMessage).toHaveBeenCalledWith(
      "auth_session_dropped",
      expect.objectContaining({
        tags: { auth_drop_code: "stored_blob_invalid", auth_drop_status: "" },
      }),
    );
  });

  it("captures _recoverAndRefresh dropping a present-but-invalid blob", () => {
    authDebug("GoTrueClient@0", "#_recoverAndRefresh()", "session from storage", { access_token: "SECRET.JWT.A" });
    authDebug("GoTrueClient@0", "#_recoverAndRefresh()", "session is not valid");
    expect(captureMessage).toHaveBeenCalledTimes(1);
  });

  it("stays silent on a signed-out cold start (null session logs the same 'not valid' line)", () => {
    // _recoverAndRefresh logs 'session is not valid' even when storage held
    // NOTHING — the null guard only covers _removeSession(), not the debug
    // line. This fired a false auth_session_dropped on every signed-out cold
    // start (the 7.6k-event Sentry flood).
    authDebug("GoTrueClient@0", "#_recoverAndRefresh()", "session from storage", null);
    authDebug("GoTrueClient@0", "#_recoverAndRefresh()", "session is not valid");
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it("stays silent on a transient (retryable) refresh failure that keeps the session", () => {
    // auth-js logs the generic "refresh failed" line for retryable network
    // errors too, but does NOT remove the session — we must not false-positive.
    authDebug("GoTrueClient@0", "#_recoverAndRefresh()", "refresh failed", { name: "AuthRetryableFetchError", status: 0 });
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it("stays silent on ordinary session-load lines and never reads the token blob", () => {
    authDebug("GoTrueClient@0", "#__loadSession()", "session from storage", SESSION_BLOB);
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it("a valid load line does not leak 'blob present' into a later signed-out check", () => {
    // Valid signed-in load…
    authDebug("GoTrueClient@0", "#getSession()", "session from storage", SESSION_BLOB);
    // …then a later signed-out recovery pass logs its OWN null load line first,
    // which must reset the flag before its verdict line arrives.
    authDebug("GoTrueClient@0", "#_recoverAndRefresh()", "session from storage", null);
    authDebug("GoTrueClient@0", "#_recoverAndRefresh()", "session is not valid");
    expect(captureMessage).not.toHaveBeenCalled();
  });
});
