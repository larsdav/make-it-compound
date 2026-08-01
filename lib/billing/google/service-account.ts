/**
 * Google Play Developer API authentication — service-account OAuth2, no SDK.
 *
 * The SA-JWT → access-token dance mirrors the FCM HTTP v1 client in
 * lib/notifications/push.ts (the proven Workers-safe implementation of this
 * exact flow): sign an RS256 JWT with the service account's private key via
 * `jose`, exchange it at Google's token endpoint, cache the 1h token at
 * module level. The only differences are the OAuth scope
 * (`androidpublisher`) and the secret it reads
 * (GOOGLE_PLAY_SERVICE_ACCOUNT_JSON — raw or base64-encoded JSON, tolerant
 * of url-safe alphabets / missing padding, same as the FCM secret whose
 * strict-atob failure once killed push for every device at once).
 */

export interface GooglePlayServiceAccount {
  client_email: string;
  private_key:  string;
  token_uri:    string;
}

/** Normalize base64 into the strict alphabet `atob` accepts (see push.ts). */
function normalizeBase64(input: string): string {
  let s = input.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  const remainder = s.length % 4;
  if (remainder === 2) s += "==";
  else if (remainder === 3) s += "=";
  return s;
}

/** Parse the secret as raw JSON or base64-encoded JSON; throws on garbage. */
export function parseGoogleServiceAccount(raw: string): GooglePlayServiceAccount {
  const trimmed = raw.trim();
  let json: unknown;
  try {
    json = JSON.parse(trimmed);
  } catch {
    let decoded: string;
    try {
      decoded = atob(normalizeBase64(trimmed));
    } catch {
      throw new Error("Google Play service account is neither valid JSON nor base64-encoded JSON");
    }
    try {
      json = JSON.parse(decoded);
    } catch {
      throw new Error("Google Play service account base64 did not decode to valid JSON");
    }
  }
  const obj = json as Partial<GooglePlayServiceAccount>;
  if (!obj.client_email || !obj.private_key) {
    throw new Error("Invalid Google Play service account JSON");
  }
  return {
    client_email: obj.client_email,
    private_key:  obj.private_key,
    token_uri:    obj.token_uri ?? "https://oauth2.googleapis.com/token",
  };
}

let accessTokenCache: { token: string; expEpochSeconds: number; saKey: string } | null = null;

/** Safety margin subtracted from expiry so a call never races a dying token. */
const ACCESS_TOKEN_REFRESH_SKEW_SECONDS = 300;

/** Test hook — clears the module-level token cache. */
export function __resetGoogleTokenCacheForTests(): void {
  accessTokenCache = null;
}

async function fetchAccessToken(
  sa: GooglePlayServiceAccount,
): Promise<{ token: string; expEpochSeconds: number }> {
  const { SignJWT, importPKCS8 } = await import("jose");
  const now = Math.floor(Date.now() / 1000);
  const expEpochSeconds = now + 3600;
  const jwt = await new SignJWT({
    scope: "https://www.googleapis.com/auth/androidpublisher",
  })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(sa.client_email)
    .setSubject(sa.client_email)
    .setAudience(sa.token_uri)
    .setIssuedAt(now)
    .setExpirationTime(expEpochSeconds)
    .sign(await importPKCS8(sa.private_key, "RS256"));

  const res = await fetch(sa.token_uri, {
    method:  "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body:    new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion:  jwt,
    }),
  });
  if (!res.ok) throw new Error(`Play token exchange failed: ${res.status}`);
  const json = (await res.json()) as { access_token?: string };
  if (!json.access_token) throw new Error("Play token exchange: no access_token");
  return { token: json.access_token, expEpochSeconds };
}

/**
 * Mint (or reuse) an androidpublisher-scoped access token. Keyed by
 * `client_email` so a rotated SA never reuses the old account's token;
 * `forceRefresh` bypasses the cache for a one-shot retry after a 401.
 */
export async function mintAndroidPublisherToken(
  sa: GooglePlayServiceAccount,
  opts: { forceRefresh?: boolean } = {},
): Promise<string> {
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (
    !opts.forceRefresh &&
    accessTokenCache &&
    accessTokenCache.saKey === sa.client_email &&
    accessTokenCache.expEpochSeconds - ACCESS_TOKEN_REFRESH_SKEW_SECONDS > nowSeconds
  ) {
    return accessTokenCache.token;
  }
  const minted = await fetchAccessToken(sa);
  accessTokenCache = { token: minted.token, expEpochSeconds: minted.expEpochSeconds, saKey: sa.client_email };
  return minted.token;
}
