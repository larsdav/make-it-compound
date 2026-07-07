/**
 * Cookie-consent state, shared by the banner (the writer) and any code that
 * sets a non-essential cookie (the readers — currently AttributionCapture).
 *
 * localStorage-backed. The banner dispatches a synthetic StorageEvent on
 * accept so same-tab listeners react immediately (the native `storage` event
 * only fires in OTHER tabs). Client-side only — never import from server code.
 */
export const CONSENT_KEY = "mic-cookie-consent";

export function hasCookieConsent(): boolean {
  try {
    return localStorage.getItem(CONSENT_KEY) === "1";
  } catch {
    // Storage blocked (private mode / permissions) — treat as not consented.
    return false;
  }
}
