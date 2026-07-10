/**
 * Native push dispatch via FCM HTTP v1.
 *
 * Used by `lib/notifications.ts` (one call appended after the in-app
 * notification row + WebSocket fanout). Always wrap calls to
 * `dispatchPushIfTokens` in try/catch — a misconfigured FCM key, an
 * expired service-account credential, or a network blip MUST NOT fail
 * the surrounding notification write.
 *
 * FCM HTTP v1 covers both Android (native FCM) and iOS (FCM proxies APNs).
 * That keeps us to one credential + one HTTP path. The trade-off is one
 * extra hop vs hitting APNs directly — fine at our scale.
 *
 * Configuration:
 *   - `FCM_SERVICE_ACCOUNT_JSON` (wrangler secret): the full Google service
 *     account JSON for the Firebase project, base64-encoded OR raw JSON.
 *     If absent the helper is a no-op (safe default for envs without
 *     mobile clients).
 *
 * Token cleanup:
 *   - FCM returns errors with `errorCode = 'UNREGISTERED'` or
 *     `'INVALID_ARGUMENT'` when a token is dead. We delete those rows
 *     inline so the next send to the user doesn't try them again.
 *
 * Wired into `notify()` (one appended `waitUntil(dispatchPushIfTokens(...))`).
 *
 * Observability: this dispatcher MUST NOT throw (it would take down the
 * surrounding notification write), but it MUST log WHY a send produced
 * nothing. Every failure mode — unparseable credential, token-exchange
 * failure, per-token FCM rejection (SENDER_ID_MISMATCH, APNs not
 * configured, UNREGISTERED) — is logged via `logger`, because a silent
 * `{ sent: 0 }` was previously the only signal and made push outages
 * undiagnosable (the 2026-06-22 "in-app works, nothing on device" report).
 */

import type { D1Database } from "@cloudflare/workers-types";
import { logger } from "@/lib/log";
import { suppressOutboundMessaging } from "@/lib/prod-guard";

const log = logger.child({ module: "push" });
// NOTE: jose imports are deferred to inside mintAccessToken to avoid
// pulling the ESM jose bundle into Jest's module graph for every test
// that imports this file. Same pattern as lib/auth/api-user.ts.

/**
 * Minimal env shape this dispatcher needs. Using a structural subset
 * (rather than `CompoundEnv`) means the FCM secret can be added later as
 * a wrangler secret + a single line in `lib/db/env.d.ts` without
 * coupling. Callers just pass their `env` — `CompoundEnv` satisfies this
 * interface structurally once `FCM_SERVICE_ACCOUNT_JSON` lands on it.
 */
export interface PushEnv {
  DB_CORE:                   D1Database;
  FCM_SERVICE_ACCOUNT_JSON?: string;
  /** Wrangler `ENVIRONMENT` var — gates dev-worker push suppression. Read off
   *  the binding (not process.env) so it works in the plain consumer worker. */
  ENVIRONMENT?:              string;
}

export interface PushPayload {
  title:        string;
  body:         string;
  /** Deep link the app opens on tap, e.g. "compound://transactions/abc". */
  url?:         string;
  /** Free-form data the RN client can read; values must be strings (FCM rule). */
  data?:        Record<string, string>;
  /** Identifier to coalesce duplicates on-device (FCM `collapse_key`). */
  collapseKey?: string;
  /** Android notification channel (created client-side in mobile/lib/push.ts —
   *  keep the ids in lockstep). Omitted → the app's "default" channel. */
  channelId?:   string;
}

/**
 * Android notification channel per notification type, so users get granular
 * OS-level control (Gap 12). Ids must match the channels the mobile client
 * creates in `mobile/lib/push.ts` `registerForPushNotifications`.
 */
export function androidChannelForType(type: string): string {
  switch (type) {
    case "budget_threshold_warning":
    case "budget_threshold_over":
    case "spending_anomaly":
    case "recurring_detected":
    case "monthly_report":
      return "budget-alerts";
    case "coach_message":
    case "coach_invoice":
    case "coach_connected":
    case "coach_disconnected":
      return "coach-activity";
    case "goal_completed":
    case "goal_halfway":
    case "debt_paid_off":
    case "net_worth_milestone":
      return "milestones";
    default:
      // Plaid health, billing, security, lifecycle, system.
      return "account";
  }
}

interface DeviceTokenRow {
  id:       string;
  platform: "ios" | "android";
  token:    string;
}

interface FcmResponse {
  name?: string;
  error?: {
    code:    number;
    message: string;
    status:  string;
    details?: Array<{ errorCode?: string }>;
  };
}

/**
 * Send the payload to every registered device for the user. Returns
 * counts so the caller can log them; never throws on per-token errors.
 *
 * No-op when:
 *   - `FCM_SERVICE_ACCOUNT_JSON` is unset
 *   - the user has zero rows in `device_tokens`
 *   - the resolved env has no DB_CORE binding (e.g. unit tests)
 */
export async function dispatchPushIfTokens(
  userId:  string,
  payload: PushPayload,
  env:     PushEnv,
): Promise<{ sent: number; pruned: number }> {
  // Native push is suppressed on the deployed dev worker — only production
  // pushes to real devices (see suppressOutboundMessaging). Mirrors the email
  // gate in lib/email.ts trackedSend.
  if (suppressOutboundMessaging(env.ENVIRONMENT)) {
    log.info("push_suppressed_non_prod", { userId });
    return { sent: 0, pruned: 0 };
  }

  const serviceAccountRaw = env.FCM_SERVICE_ACCOUNT_JSON;
  if (!serviceAccountRaw || !env.DB_CORE) {
    return { sent: 0, pruned: 0 };
  }

  const tokens = await env.DB_CORE
    .prepare(`SELECT id, platform, token FROM device_tokens WHERE user_id = ?`)
    .bind(userId)
    .all<DeviceTokenRow>();

  const rows = tokens.results ?? [];
  if (rows.length === 0) return { sent: 0, pruned: 0 };

  let accessToken: string;
  let projectId:   string;
  let credentials: ServiceAccount;
  try {
    credentials = parseServiceAccount(serviceAccountRaw);
    projectId   = credentials.project_id;
    accessToken = await mintAccessToken(credentials);
  } catch (err) {
    // Bad credential or token-exchange failure. This kills push for EVERY
    // device at once, so surface it loudly — but never throw (that would
    // fail the notification write). A common cause is the service-account
    // private_key being newline-mangled when set via `wrangler secret put`
    // (store it base64-encoded to avoid that).
    log.error("fcm_credential_failed", { userId, tokenCount: rows.length, err });
    return { sent: 0, pruned: 0 };
  }

  const endpoint = `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;
  let sent   = 0;
  let pruned = 0;
  const deadIds: string[] = [];

  // The cached token can go stale between mint and send (SA key rotated or
  // revoked out from under us). Re-mint ONCE, shared across every device in
  // this fan-out — the first row to hit a 401/UNAUTHENTICATED re-mints; any
  // other rows racing the same failure await that same in-flight re-mint
  // instead of each minting their own.
  let remintPromise: Promise<string> | null = null;
  const remintTokenOnce = (): Promise<string> => {
    if (!remintPromise) remintPromise = mintAccessToken(credentials, { forceRefresh: true });
    return remintPromise;
  };
  const postToFcm = (token: string, message: unknown) =>
    fetch(endpoint, {
      method:  "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type":  "application/json",
      },
      body: JSON.stringify({ message }),
    });

  await Promise.all(
    rows.map(async (row) => {
      const message = buildFcmMessage(row, payload);
      try {
        let res  = await postToFcm(accessToken, message);
        let json = (await res.json().catch(() => ({}))) as FcmResponse;
        if (isAuthError(res.status, json)) {
          // Stale/revoked cached token (rotation edge) — re-mint once and
          // retry this send before treating it as a real rejection.
          const fresh = await remintTokenOnce();
          res  = await postToFcm(fresh, message);
          json = (await res.json().catch(() => ({}))) as FcmResponse;
        }
        if (res.ok && json.name) {
          sent += 1;
          return;
        }
        if (isDeadTokenError(json)) {
          deadIds.push(row.id);
          pruned += 1;
          return;
        }
        // A non-OK response that ISN'T a dead token: the message reached
        // FCM but was rejected (SENDER_ID_MISMATCH from a token built
        // against a different Firebase project, "Auth error from APNS"
        // when the APNs key isn't uploaded to Firebase, THIRD_PARTY_AUTH_ERROR,
        // quota, etc.). Log the exact FCM error code so the cause is
        // diagnosable — the token stays put for retry.
        log.error("fcm_send_rejected", {
          userId,
          platform:  row.platform,
          httpStatus: res.status,
          fcmStatus: json.error?.status,
          errorCode: json.error?.details?.[0]?.errorCode,
          message:   json.error?.message,
        });
      } catch (err) {
        // Network blip — leave the row alone, retry on next event.
        log.warn("fcm_send_network_error", { userId, platform: row.platform, err });
      }
    }),
  );

  if (deadIds.length > 0) {
    const placeholders = deadIds.map(() => "?").join(",");
    await env.DB_CORE
      .prepare(`DELETE FROM device_tokens WHERE id IN (${placeholders})`)
      .bind(...deadIds)
      .run();
  }

  return { sent, pruned };
}

function buildFcmMessage(row: DeviceTokenRow, payload: PushPayload) {
  const data: Record<string, string> = { ...(payload.data ?? {}) };
  if (payload.url) data.url = payload.url;

  const android: Record<string, unknown> = {};
  if (payload.collapseKey) android.collapse_key = payload.collapseKey;
  if (payload.channelId) android.notification = { channel_id: payload.channelId };

  return {
    token:        row.token,
    notification: { title: payload.title, body: payload.body },
    data,
    ...(row.platform === "ios"
      ? payload.collapseKey
        ? { apns: { headers: { "apns-collapse-id": payload.collapseKey } } }
        : {}
      : Object.keys(android).length > 0
        ? { android }
        : {}),
  };
}

function isDeadTokenError(json: FcmResponse): boolean {
  if (!json.error) return false;
  if (json.error.status === "NOT_FOUND") return true;
  const detail = json.error.details?.[0]?.errorCode;
  return detail === "UNREGISTERED" || detail === "INVALID_ARGUMENT";
}

/** True when an FCM send was rejected because the Bearer token itself is bad
 *  (expired/revoked/wrong-project) — distinct from a dead device token. */
function isAuthError(status: number, json: FcmResponse): boolean {
  if (status === 401) return true;
  return json.error?.status === "UNAUTHENTICATED";
}

interface ServiceAccount {
  client_email: string;
  private_key:  string;
  project_id:   string;
  token_uri:    string;
}

/**
 * Normalize a base64 string into the strict alphabet `atob` accepts.
 *
 * `atob` is unforgiving: it rejects the URL-safe alphabet (`-`,`_`) and any
 * input whose length isn't a multiple of 4 (missing `=` padding). A
 * service-account secret base64-encoded by CI, `base64 -w0`, or a quick
 * `btoa`/language helper can easily land in one of those forms — and when it
 * did in production it threw `InvalidCharacterError` and killed FCM push for
 * EVERY device at once (2026-06-23). Normalizing here recovers a merely
 * non-standard encoding instead of failing closed; a genuinely garbage value
 * still throws below and is handled by the caller.
 */
function normalizeBase64(input: string): string {
  // Drop all whitespace (a wrapped/multi-line secret), then map url-safe → std.
  let s = input.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  const remainder = s.length % 4;
  if (remainder === 2) s += "==";
  else if (remainder === 3) s += "=";
  // remainder === 1 is structurally invalid base64 — leave it for atob to reject.
  return s;
}

function parseServiceAccount(raw: string): ServiceAccount {
  const trimmed = raw.trim();
  let json: unknown;
  try {
    json = JSON.parse(trimmed);
  } catch {
    // Not raw JSON — treat it as base64-encoded JSON (the recommended form, to
    // avoid `wrangler secret put` mangling the private_key's newlines). Decode
    // tolerantly (url-safe + missing padding) and surface a CLEAR error rather
    // than leaking atob's cryptic InvalidCharacterError up the stack.
    let decoded: string;
    try {
      decoded = atob(normalizeBase64(trimmed));
    } catch {
      throw new Error(
        "FCM service account is neither valid JSON nor base64-encoded JSON",
      );
    }
    try {
      json = JSON.parse(decoded);
    } catch {
      throw new Error("FCM service account base64 did not decode to valid JSON");
    }
  }
  const obj = json as Partial<ServiceAccount>;
  if (!obj.client_email || !obj.private_key || !obj.project_id) {
    throw new Error("Invalid FCM service account JSON");
  }
  return {
    client_email: obj.client_email,
    private_key:  obj.private_key,
    project_id:   obj.project_id,
    token_uri:    obj.token_uri ?? "https://oauth2.googleapis.com/token",
  };
}

/**
 * Cached OAuth2 access token for the FCM service account — module-level,
 * single-slot (mirrors lib/push/web-push.ts's `signKeyCache` memoization
 * style). Minting a token means an RS256 JWT sign + a network POST to
 * Google's OAuth endpoint; tokens are valid for 1h, so without this cache a
 * digest fan-out of thousands of users meant thousands of avoidable round
 * trips (one per `dispatchPushIfTokens` call). Keyed by the service
 * account's `client_email` so a rotated SA can never reuse a token minted
 * for the old one.
 */
let accessTokenCache: { token: string; expEpochSeconds: number; saKey: string } | null = null;

/** Safety margin (seconds) subtracted from the token's real expiry so an
 *  in-flight send never races a token that expires mid-request. */
const ACCESS_TOKEN_REFRESH_SKEW_SECONDS = 300;

async function fetchAccessToken(sa: ServiceAccount): Promise<{ token: string; expEpochSeconds: number }> {
  const { SignJWT, importPKCS8 } = await import("jose");
  const now = Math.floor(Date.now() / 1000);
  const expEpochSeconds = now + 3600;
  const jwt = await new SignJWT({
    scope: "https://www.googleapis.com/auth/firebase.messaging",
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
  if (!res.ok) throw new Error(`FCM token exchange failed: ${res.status}`);
  const json = (await res.json()) as { access_token?: string };
  if (!json.access_token) throw new Error("FCM token exchange: no access_token");
  return { token: json.access_token, expEpochSeconds };
}

/**
 * Mints (or reuses a cached) short-lived OAuth2 access token for the FCM
 * service account. Equivalent to what google-auth-library does, but with no
 * Node deps — `jose` already ships in this codebase.
 *
 * `forceRefresh` bypasses the cache — used by the caller's one-shot retry
 * when FCM rejects a cached token as unauthenticated (a rotated/revoked SA).
 */
async function mintAccessToken(sa: ServiceAccount, opts: { forceRefresh?: boolean } = {}): Promise<string> {
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (
    !opts.forceRefresh &&
    accessTokenCache &&
    accessTokenCache.saKey === sa.client_email &&
    accessTokenCache.expEpochSeconds - ACCESS_TOKEN_REFRESH_SKEW_SECONDS > nowSeconds
  ) {
    return accessTokenCache.token;
  }
  const { token, expEpochSeconds } = await fetchAccessToken(sa);
  accessTokenCache = { token, expEpochSeconds, saKey: sa.client_email };
  return token;
}

/** Test-only: clear the module-level access-token cache so jest test files
 *  that reuse the same service account across cases don't leak state. */
export function __resetFcmAccessTokenCacheForTests(): void {
  accessTokenCache = null;
}
