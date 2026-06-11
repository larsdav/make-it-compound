/**
 * Bearer step-up client — the mobile counterpart of the web's
 * `mic-mfa-step` cookie.
 *
 * Flow: run a TOTP challenge through supabase-js (`challengeAndVerify`
 * rotates the session, stamping a fresh `totp` entry into the access
 * token's `amr` claims) → POST /api/auth/step-up with the NEW token →
 * hold the minted proof in memory (lib/step-up-state.ts) and send it as
 * `x-mic-step-up` on gated calls (account delete, data export, session
 * revoke, recovery codes). Memory-only on purpose: the proof is worth 5
 * minutes and must not outlive the app process.
 */

import { supabase } from "./supabase";
import { api, ApiError } from "./api";
import { getStepUpToken, setStepUpToken, clearStepUpToken } from "./step-up-state";

export { getStepUpToken, clearStepUpToken as clearStepUp };

export type StepUpStatus =
  | "ok"               // proof minted (or gates are no-ops server-side)
  | "mfa_not_enrolled" // user has no TOTP factor — route to enrollment
  | "needs_code";      // caller must collect a TOTP code and call verifyStepUp

/**
 * Try to mint a proof from the CURRENT session (covers "user verified TOTP
 * seconds ago at login"). Returns "needs_code" when a fresh challenge is
 * required — show the StepUpSheet then.
 */
export async function ensureStepUp(): Promise<StepUpStatus> {
  if (getStepUpToken()) return "ok";
  try {
    const res = await api.auth.stepUp();
    setStepUpToken(res.token, res.expiresInMs);
    return "ok";
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.code === "mfa_not_enrolled") return "mfa_not_enrolled";
      if (err.code === "unavailable") return "ok"; // gates are no-ops too
    }
    return "needs_code";
  }
}

/**
 * Verify a TOTP code and mint the proof. Throws on a wrong code (supabase
 * error) — the sheet shows the shake/retry UX.
 */
export async function verifyStepUp(code: string): Promise<void> {
  const { data: factorData, error: factorError } = await supabase.auth.mfa.listFactors();
  if (factorError) throw factorError;
  const totp = factorData.totp[0];
  if (!totp) throw new ApiError(403, "mfa_not_enrolled", "No authenticator set up.");

  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: totp.id, code });
  if (error) throw error;

  // The verify rotated the session — the next getAccessToken() resolves the
  // fresh token whose amr carries the new totp timestamp.
  const res = await api.auth.stepUp();
  setStepUpToken(res.token, res.expiresInMs);
}
