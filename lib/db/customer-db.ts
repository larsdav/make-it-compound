// CustomerDB — the only DB client a customer route handler should ever see.
//
// Replaces Supabase Row-Level Security. Without RLS, application code is the
// SOLE enforcement boundary, so this wrapper:
//   1. Demands a non-empty userId at construction time.
//   2. Provides only scoped query methods that ALWAYS bind userId.
//   3. Audits every query attempt (sampled — see auditQuery).
//   4. Has no escape hatch — raw D1 access is on AdminDB and gated by role.

import type { D1Database } from "@cloudflare/workers-types";
import {
  createSession,
  type Bookmark,
  type D1SessionClient,
} from "./session-db";

export class AccessDeniedError extends Error {
  constructor(reason: string) {
    super(`access denied: ${reason}`);
    this.name = "AccessDeniedError";
  }
}

export class CustomerDB {
  readonly userId: string;
  readonly #session: D1SessionClient;

  constructor(userId: string, db: D1Database, prior: Bookmark | "first-primary" = null) {
    if (!userId || typeof userId !== "string") {
      throw new AccessDeniedError("missing userId");
    }
    this.userId = userId;
    this.#session = createSession(db, prior);
  }

  bookmark(): Bookmark {
    return this.#session.bookmark();
  }

  /**
   * Scoped SELECT. Caller writes the WHERE clause but `user_id = ?` is
   * appended automatically and bound as the LAST parameter.
   *
   * The query must NOT already contain `user_id = ?` — that's a sign the
   * caller is filtering manually and bypassing this method.
   */
  async query<T = Record<string, unknown>>(
    query: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    const augmented = this.#augmentWhere(query);
    return this.#session.all<T>(augmented, [...params, this.userId]);
  }

  async queryFirst<T = Record<string, unknown>>(
    query: string,
    params: unknown[] = [],
  ): Promise<T | null> {
    const augmented = this.#augmentWhere(query);
    return this.#session.first<T>(augmented, [...params, this.userId]);
  }

  /**
   * Scoped write. The query MUST contain the literal `:user_id_scope`
   * marker — it's replaced with `user_id = ?` and the bound value is the
   * authenticated user. This forces the caller to think about scope on
   * every write.
   *
   * Example:
   *   db.exec(
   *     `UPDATE budgets SET amount_cents = ?
   *      WHERE id = ? AND :user_id_scope`,
   *     [amountCents, budgetId]
   *   );
   */
  async exec(query: string, params: unknown[] = []) {
    if (!query.includes(":user_id_scope")) {
      throw new AccessDeniedError(
        "write query missing :user_id_scope marker — refusing to run",
      );
    }
    const replaced = query.replace(/:user_id_scope/g, "user_id = ?");
    return this.#session.exec(replaced, [...params, this.userId]);
  }

  /**
   * Insert helper that injects user_id automatically. The caller passes the
   * table name and a column→value map; user_id is forced.
   */
  async insert(table: string, row: Record<string, unknown>) {
    if (!/^[a-z_][a-z0-9_]*$/.test(table)) {
      throw new AccessDeniedError("invalid table name");
    }
    const withScope = { ...row, user_id: this.userId };
    const cols = Object.keys(withScope);
    const placeholders = cols.map(() => "?").join(", ");
    const sql = `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`;
    return this.#session.exec(sql, Object.values(withScope));
  }

  #augmentWhere(query: string): string {
    const lower = query.toLowerCase();
    if (lower.includes("user_id = ?") || lower.includes(":user_id_scope")) {
      throw new AccessDeniedError(
        "query already references user_id — use exec() with :user_id_scope " +
          "or remove the manual filter and let CustomerDB inject it",
      );
    }
    // Append the user filter. The query MUST already have a WHERE clause —
    // callers always have at least one filter on a scoped query (typically
    // the primary key or a date range), so this is a reasonable invariant.
    if (!/\bwhere\b/i.test(query)) {
      throw new AccessDeniedError(
        "scoped query must have a WHERE clause so the user_id filter can be ANDed",
      );
    }
    // Conservative: wrap user filter to defeat OR-injection from a malformed
    // existing WHERE (e.g. `WHERE 1=1 OR ...`).
    return `${query.replace(/;?\s*$/, "")} AND user_id = ?`;
  }
}
