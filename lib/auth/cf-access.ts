/**
 * Cloudflare Access JWT verifier.
 *
 * When dev.makeitcompound.com is gated by CF Access, every request that
 * passes the policy arrives with two headers:
 *
 *   Cf-Access-Authenticated-User-Email   verified user email
 *   Cf-Access-Jwt-Assertion              signed JWT proving Access auth
 *
 * The header alone is NOT enough — anyone could spoof it locally. The
 * JWT must be verified against Cloudflare's JWKS for the team domain
 * before we trust the email. This module does that verification + caches
 * the JWKS in-memory for the worker lifetime (cheap; Access keys rotate
 * but the SDK handles new keys via JWKS rotation).
 *
 * Required env vars (set on the dev worker only):
 *   CF_ACCESS_TEAM_DOMAIN   e.g. "makeitcompound" → JWKS at
 *                            https://makeitcompound.cloudflareaccess.com/cdn-cgi/access/certs
 *   CF_ACCESS_AUD           the `aud` value Cloudflare stamps the JWT
 *                            with — copy from Access → Apps → MIC Dev →
 *                            Overview → "Application Audience (AUD) Tag"
 */

import { createRemoteJWKSet, jwtVerify } from "jose";

interface AccessClaims {
  email:    string;
  sub:      string;       // user ID
  iat:      number;
  exp:      number;
  aud:      string | string[];
  iss:      string;
  identity_nonce?: string;
}

let jwksCache: ReturnType<typeof createRemoteJWKSet> | null = null;
let cachedTeam: string | null = null;

function getJwks(teamDomain: string) {
  if (jwksCache && cachedTeam === teamDomain) return jwksCache;
  const url = new URL(`https://${teamDomain}.cloudflareaccess.com/cdn-cgi/access/certs`);
  jwksCache = createRemoteJWKSet(url);
  cachedTeam = teamDomain;
  return jwksCache;
}

/**
 * Verify a CF Access JWT and return the claims. Returns null if invalid,
 * expired, signed by the wrong key, or if the env isn't configured
 * (CF Access not in front of this worker — fail closed).
 */
export async function verifyCfAccessJwt(jwt: string | null): Promise<AccessClaims | null> {
  if (!jwt) return null;
  const teamDomain = process.env.CF_ACCESS_TEAM_DOMAIN;
  const aud        = process.env.CF_ACCESS_AUD;
  if (!teamDomain || !aud) return null;

  try {
    const { payload } = await jwtVerify(jwt, getJwks(teamDomain), {
      issuer:   `https://${teamDomain}.cloudflareaccess.com`,
      audience: aud,
    });
    if (typeof payload.email !== "string" || !payload.email) return null;
    return payload as unknown as AccessClaims;
  } catch {
    return null;
  }
}

/**
 * Convenience for routes/middleware — pull the JWT from the
 * `Cf-Access-Jwt-Assertion` header, verify it, return claims or null.
 */
export async function readVerifiedAccessIdentity(
  headers: Headers,
): Promise<{ email: string; sub: string } | null> {
  const jwt = headers.get("cf-access-jwt-assertion");
  const claims = await verifyCfAccessJwt(jwt);
  if (!claims) return null;
  return { email: claims.email, sub: claims.sub };
}
