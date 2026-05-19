// CacheService — typed wrapper around Workers KV.
//
// Conventions:
//   - Keys use ':' as delimiter, never '/'.
//   - Values are JSON-serialized.
//   - TTLs are in seconds.
//   - Use namespaced helper methods (getFeatureFlag, getBalance, …) for any
//     key that's read in more than one place — keeps the schema in one file.

import type { KVNamespace } from "@cloudflare/workers-types";

export class CacheService {
  constructor(private readonly kv: KVNamespace) {}

  async get<T>(key: string): Promise<T | null> {
    const raw = await this.kv.get(key, "json");
    return (raw as T) ?? null;
  }

  async set<T>(key: string, value: T, ttlSeconds?: number): Promise<void> {
    await this.kv.put(key, JSON.stringify(value), {
      expirationTtl: ttlSeconds,
    });
  }

  async delete(key: string): Promise<void> {
    await this.kv.delete(key);
  }

  /** Delete every key under a prefix. Bounded by KV list page size (1000). */
  async deletePrefix(prefix: string): Promise<number> {
    let deleted = 0;
    let cursor: string | undefined;
    do {
      const page = await this.kv.list({ prefix, cursor });
      await Promise.all(page.keys.map((k) => this.kv.delete(k.name)));
      deleted += page.keys.length;
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    return deleted;
  }

  // ── Feature flags ─────────────────────────────────────────────────────────

  static featureFlagKey(name: string) {
    return `feature:flag:${name}`;
  }
  static featureFlagsAllKey() {
    return "feature:flags:all";
  }
  static FEATURE_FLAG_TTL = 60; // seconds

  // ── Plaid ────────────────────────────────────────────────────────────────

  static balanceKey(userId: string, accountId: string) {
    return `balance:cache:${userId}:${accountId}`;
  }
  static BALANCE_TTL = 300; // 5 min

  static plaidCursorKey(userId: string) {
    return `plaid:cursor:${userId}`;
  }
  static PLAID_CURSOR_TTL = 86400 * 30; // 30 days

  static plaidRetryKey(itemId: string) {
    return `plaid:retry:${itemId}`;
  }

  // ── Coach ────────────────────────────────────────────────────────────────

  static coachPublicProfileKey(coachId: string) {
    return `coach:profile:public:${coachId}`;
  }
  static COACH_PUBLIC_PROFILE_TTL = 3600; // 1 hour

  // ── JWKS (Supabase auth public keys) ─────────────────────────────────────

  static jwksKey() {
    return "kv:jwks:supabase";
  }
  static JWKS_TTL = 3600; // 1 hour

  // ── Misc ────────────────────────────────────────────────────────────────

  static healthMetadataKey() {
    return "health:metadata";
  }

  static ledgerRegistryKey() {
    return "ledger:db:registry";
  }

  static maintenanceKey() {
    return "app:maintenance:active";
  }
}
