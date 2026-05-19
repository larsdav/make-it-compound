// AdminDB — unrestricted D1 access. Instantiable ONLY when:
//   1. The validated JWT has role = 'admin', AND
//   2. The JWT email matches ADMIN_EMAIL.
//
// Both checks happen in the auth middleware (lib/middleware/auth.ts) and
// are re-asserted at construction time as a defense-in-depth measure.

import type { D1Database } from "@cloudflare/workers-types";
import {
  createSession,
  type Bookmark,
  type D1SessionClient,
} from "./session-db";
import { AccessDeniedError } from "./customer-db";

export interface AdminPrincipal {
  role: string;
  email: string;
}

export class AdminDB {
  readonly principal: AdminPrincipal;
  readonly #session: D1SessionClient;

  constructor(
    principal: AdminPrincipal,
    adminEmail: string,
    db: D1Database,
    prior: Bookmark | "first-primary" = null,
  ) {
    if (!adminEmail) {
      throw new AccessDeniedError("ADMIN_EMAIL not configured");
    }
    if (principal.role !== "admin") {
      throw new AccessDeniedError("admin role required");
    }
    if (
      !principal.email ||
      principal.email.toLowerCase() !== adminEmail.toLowerCase()
    ) {
      throw new AccessDeniedError("admin email mismatch");
    }
    this.principal = principal;
    this.#session = createSession(db, prior);
  }

  bookmark(): Bookmark {
    return this.#session.bookmark();
  }

  /** Unrestricted SELECT. Caller is responsible for any filtering. */
  query<T = Record<string, unknown>>(query: string, params: unknown[] = []) {
    return this.#session.all<T>(query, params);
  }

  first<T = Record<string, unknown>>(query: string, params: unknown[] = []) {
    return this.#session.first<T>(query, params);
  }

  /** Unrestricted write. Audit-logged by the caller. */
  exec(query: string, params: unknown[] = []) {
    return this.#session.exec(query, params);
  }
}
