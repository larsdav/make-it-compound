// Stateless JWT validation for API route handlers.
//
// Two access paths exist in Compound:
//   1. Browser-cookie auth (Supabase SSR). Used by /app/*, /coach/*, /admin/*
//      page renders. Enforced by the root middleware.ts. Untouched by this file.
//   2. Bearer-token auth. Used by API routes that may be called from the
//      portal client, from the mobile-app-in-waiting, or from webhook
//      orchestration. THIS FILE.
//
// Both paths converge on the same DB layer (CustomerDB / CoachDB / AdminDB).
// Pages construct the DB client from the cookie session; APIs from the JWT.

import { jwtVerify } from "jose";
import type { CompoundEnv } from "@/lib/db/env";
import {
  CustomerDB,
  CoachDB,
  AdminDB,
  D1_BOOKMARK_COOKIE,
} from "@/lib/db";

export class AuthError extends Error {
  readonly status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

export interface JWTPayload {
  /** Supabase user UUID */
  sub: string;
  email?: string;
  /** Application role — populated via Supabase custom claims or DB lookup */
  role?: string;
  /** Auth Assurance Level — aal2 means MFA completed */
  aal?: "aal1" | "aal2";
  iat: number;
  exp: number;
}

/**
 * Verify the Authorization: Bearer <jwt> header and return the decoded
 * payload. Throws AuthError on any failure. Caller decides how to respond.
 */
export async function validateSupabaseJWT(
  request: Request,
  env: CompoundEnv,
): Promise<JWTPayload> {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  const token = match?.[1];
  if (!token) throw new AuthError("missing bearer token");

  const secret = env.SUPABASE_JWT_SECRET;
  if (!secret) throw new AuthError("server misconfigured: no JWT secret", 500);

  try {
    const key = new TextEncoder().encode(secret);
    const { payload } = await jwtVerify(token, key, {
      algorithms: ["HS256"],
    });
    if (typeof payload.sub !== "string") throw new AuthError("invalid sub claim");
    return payload as unknown as JWTPayload;
  } catch (err) {
    if (err instanceof AuthError) throw err;
    throw new AuthError("invalid or expired token");
  }
}

/** Read the bookmark cookie. Used to continue a D1 session across requests. */
export function readBookmarkCookie(request: Request): string | null {
  const cookie = request.headers.get("cookie") ?? "";
  const match = new RegExp(`(?:^|;\\s*)${D1_BOOKMARK_COOKIE}=([^;]+)`).exec(
    cookie,
  );
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

/** Build a Set-Cookie header that persists the updated bookmark. */
export function bookmarkCookieHeader(bookmark: string | null): string | null {
  if (!bookmark) return null;
  return (
    `${D1_BOOKMARK_COOKIE}=${encodeURIComponent(bookmark)}` +
    `; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=86400`
  );
}

// ── Higher-order wrappers ────────────────────────────────────────────────────

export interface AuthContext {
  env: CompoundEnv;
  userId: string;
  jwt: JWTPayload;
  db: CustomerDB;
}

export interface CoachContext extends Omit<AuthContext, "db"> {
  db: CoachDB;
}

export interface AdminContext extends Omit<AuthContext, "db"> {
  db: AdminDB;
}

type Handler<C> = (
  request: Request,
  ctx: C,
) => Promise<Response> | Response;

/**
 * Wrap a customer-scoped API handler. The wrapper:
 *  1. Validates the JWT.
 *  2. Constructs CustomerDB with the user's bookmark (read from cookie).
 *  3. After the handler runs, persists the updated bookmark to the response.
 *  4. Maps any AuthError or AccessDeniedError to a clean 401/403 response.
 */
export function withAuth(handler: Handler<AuthContext>) {
  return async (request: Request, env: CompoundEnv): Promise<Response> => {
    let jwt: JWTPayload;
    try {
      jwt = await validateSupabaseJWT(request, env);
    } catch (err) {
      if (err instanceof AuthError) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: err.status,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
      });
    }

    // Writes (non-GET/HEAD) force first-primary so the user reads their write.
    const isWrite = !["GET", "HEAD"].includes(request.method.toUpperCase());
    const prior = isWrite ? "first-primary" : readBookmarkCookie(request);
    const db = new CustomerDB(jwt.sub, env.DB_CORE, prior);

    const response = await handler(request, { env, userId: jwt.sub, jwt, db });
    return attachBookmark(response, db.bookmark());
  };
}

/** Wrap a coach-scoped handler. JWT.role must be 'coach' or 'admin'. */
export function withCoachAuth(handler: Handler<CoachContext>) {
  return async (request: Request, env: CompoundEnv): Promise<Response> => {
    let jwt: JWTPayload;
    try {
      jwt = await validateSupabaseJWT(request, env);
    } catch (err) {
      const status = err instanceof AuthError ? err.status : 401;
      return new Response(null, { status }); // bare response — no enumeration
    }
    if (jwt.role !== "coach" && jwt.role !== "admin") {
      return new Response(null, { status: 404 });
    }
    const isWrite = !["GET", "HEAD"].includes(request.method.toUpperCase());
    const prior = isWrite ? "first-primary" : readBookmarkCookie(request);
    const db = new CoachDB(jwt.sub, env.DB_CORE, prior);
    const response = await handler(request, { env, userId: jwt.sub, jwt, db });
    return attachBookmark(response, db.bookmark());
  };
}

/**
 * Wrap an admin handler. Requires role='admin' AND email===ADMIN_EMAIL.
 * Unauthorized callers receive 404, not 403 — the route cannot be
 * confirmed to exist.
 */
export function withAdminAuth(handler: Handler<AdminContext>) {
  return async (request: Request, env: CompoundEnv): Promise<Response> => {
    let jwt: JWTPayload;
    try {
      jwt = await validateSupabaseJWT(request, env);
    } catch {
      return new Response(null, { status: 404 });
    }
    if (jwt.role !== "admin") return new Response(null, { status: 404 });
    if (
      !jwt.email ||
      !env.ADMIN_EMAIL ||
      jwt.email.toLowerCase() !== env.ADMIN_EMAIL.toLowerCase()
    ) {
      return new Response(null, { status: 404 });
    }
    const isWrite = !["GET", "HEAD"].includes(request.method.toUpperCase());
    const prior = isWrite ? "first-primary" : readBookmarkCookie(request);
    let db: AdminDB;
    try {
      db = new AdminDB(
        { role: jwt.role, email: jwt.email },
        env.ADMIN_EMAIL,
        env.DB_CORE,
        prior,
      );
    } catch {
      return new Response(null, { status: 404 });
    }
    const response = await handler(request, { env, userId: jwt.sub, jwt, db });
    return attachBookmark(response, db.bookmark());
  };
}

function attachBookmark(response: Response, bookmark: string | null): Response {
  const cookie = bookmarkCookieHeader(bookmark);
  if (!cookie) return response;
  // Clone the response so we can mutate headers safely.
  const headers = new Headers(response.headers);
  headers.append("set-cookie", cookie);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
