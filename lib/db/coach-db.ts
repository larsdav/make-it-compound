// CoachDB — scoped DB client for coach routes.
//
// A coach may:
//   - read data belonging to customers they have an active coach_connection with
//   - read + write their own coach records (coach_profiles, session_notes, …)
// A coach may NEVER write to customer data — Compound's data model has
// always been "coach sees, coach does not touch". Enforced here, not at the DB.

import type { D1Database } from "@cloudflare/workers-types";
import {
  createSession,
  type Bookmark,
  type D1SessionClient,
} from "./session-db";
import { AccessDeniedError } from "./customer-db";

export class CoachDB {
  readonly coachId: string;
  readonly #core: D1SessionClient;

  constructor(
    coachId: string,
    coreDb: D1Database,
    prior: Bookmark | "first-primary" = null,
  ) {
    if (!coachId) throw new AccessDeniedError("missing coachId");
    this.coachId = coachId;
    this.#core = createSession(coreDb, prior);
  }

  bookmark(): Bookmark {
    return this.#core.bookmark();
  }

  /**
   * Assert an active coach_connection between this coach and the customer.
   * Returns silently on success, throws AccessDeniedError otherwise.
   *
   * Every method that touches a specific customer's data MUST call this
   * first. There is no caching — re-check on every request, since a
   * customer can disconnect at any time.
   */
  async assertConnectedTo(customerId: string): Promise<void> {
    if (!customerId) throw new AccessDeniedError("missing customerId");
    const row = await this.#core.first<{ id: string }>(
      `SELECT id FROM coach_connections
       WHERE coach_id = ? AND customer_id = ? AND status = 'active'
       LIMIT 1`,
      [this.coachId, customerId],
    );
    if (!row) {
      throw new AccessDeniedError(
        "coach is not actively connected to that customer",
      );
    }
  }

  /**
   * Read customer data scoped to a specific client. The caller's query MUST
   * NOT already contain user_id — this method appends `user_id = ?` bound
   * to `customerId` after asserting the connection.
   */
  async queryClient<T = Record<string, unknown>>(
    customerId: string,
    query: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    await this.assertConnectedTo(customerId);
    if (/\buser_id\b/i.test(query)) {
      throw new AccessDeniedError(
        "queryClient: do not include user_id in the query — it's injected",
      );
    }
    if (!/\bwhere\b/i.test(query)) {
      throw new AccessDeniedError("queryClient: WHERE clause required");
    }
    const augmented = `${query.replace(/;?\s*$/, "")} AND user_id = ?`;
    await this.#logAccess(customerId, "read");
    return this.#core.all<T>(augmented, [...params, customerId]);
  }

  /** Write to a coach-owned table where rows have `coach_id`. */
  async execOwn(query: string, params: unknown[] = []) {
    if (!query.includes(":coach_id_scope")) {
      throw new AccessDeniedError(
        "coach write missing :coach_id_scope marker",
      );
    }
    const replaced = query.replace(/:coach_id_scope/g, "coach_id = ?");
    return this.#core.exec(replaced, [...params, this.coachId]);
  }

  async queryOwn<T = Record<string, unknown>>(
    query: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    if (/\bcoach_id\b/i.test(query)) {
      throw new AccessDeniedError(
        "queryOwn: do not include coach_id in the query — it's injected",
      );
    }
    if (!/\bwhere\b/i.test(query)) {
      throw new AccessDeniedError("queryOwn: WHERE clause required");
    }
    const augmented = `${query.replace(/;?\s*$/, "")} AND coach_id = ?`;
    return this.#core.all<T>(augmented, [...params, this.coachId]);
  }

  async #logAccess(customerId: string, action: string) {
    // Best-effort: failures here must never block the read.
    try {
      await this.#core.exec(
        `INSERT INTO coach_access_log (id, coach_id, customer_id, action, metadata)
         VALUES (?, ?, ?, ?, '{}')`,
        [crypto.randomUUID(), this.coachId, customerId, action],
      );
    } catch {
      // swallow — observability is a Phase 5 concern
    }
  }
}
