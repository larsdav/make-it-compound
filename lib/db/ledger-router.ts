// LedgerRouter — routes transaction reads/writes across one or more
// compound-ledger shards. Callers see a single virtual table.
//
// Shard registry lives in KV under `ledger:db:registry`. Each shard has a
// startDate and endDate (null for the current shard). The daily size cron
// auto-seals the current shard and alerts the operator to provision the
// next one (D1 creation requires wrangler CLI — cannot be done from a
// Worker at runtime).

import type { D1Database } from "@cloudflare/workers-types";
import { CacheService } from "./cache-service";
import {
  createSession,
  type Bookmark,
  type D1SessionClient,
} from "./session-db";

export interface LedgerShard {
  /** D1 database name, e.g. "compound-ledger" */
  dbName: string;
  /** wrangler binding name, e.g. "DB_LEDGER" */
  binding: string;
  /** ISO date (YYYY-MM-DD), inclusive */
  startDate: string;
  /** ISO date or null for current shard */
  endDate: string | null;
  isCurrent: boolean;
}

const BOOTSTRAP: LedgerShard = {
  dbName: "compound-ledger",
  binding: "DB_LEDGER",
  startDate: "2024-01-01",
  endDate: null,
  isCurrent: true,
};

export class LedgerRouter {
  #shards: LedgerShard[] = [];
  #loaded = false;

  constructor(
    /**
     * Map of binding name → D1 database. Pass every ledger binding the
     * Worker has access to — typically `{ DB_LEDGER: env.DB_LEDGER }` and
     * extra entries once additional shards are provisioned.
     */
    private readonly bindings: Record<string, D1Database>,
    private readonly cache: CacheService,
  ) {}

  async #load() {
    if (this.#loaded) return;
    const stored = await this.cache.get<LedgerShard[]>(
      CacheService.ledgerRegistryKey(),
    );
    if (stored && stored.length > 0) {
      this.#shards = stored;
    } else {
      this.#shards = [BOOTSTRAP];
      await this.cache.set(
        CacheService.ledgerRegistryKey(),
        this.#shards,
        // no TTL — registry is permanent
      );
    }
    this.#loaded = true;
  }

  async getCurrentShard(): Promise<LedgerShard> {
    await this.#load();
    const cur = this.#shards.find((s) => s.isCurrent);
    if (!cur) throw new Error("ledger registry has no current shard");
    return cur;
  }

  async listShards(): Promise<LedgerShard[]> {
    await this.#load();
    return this.#shards.slice();
  }

  /** Write goes to the current shard, always forced to the primary. */
  async write(query: string, params: unknown[]): Promise<void> {
    const cur = await this.getCurrentShard();
    const db = this.#resolveBinding(cur.binding);
    await createSession(db, "first-primary").exec(query, params);
  }

  /**
   * Range read. The query MUST be parameterized over a date range and MUST
   * include a `user_id = ?` clause as the first bound parameter — callers
   * always know which user's transactions they're looking at. The router
   * fans out across every shard whose date range overlaps [startDate,
   * endDate] and merges results sorted by `date DESC, id DESC`.
   */
  async readRange<T extends { date: string; id: string }>(
    query: string,
    params: unknown[],
    startDate: string,
    endDate: string,
    bookmark: Bookmark = null,
  ): Promise<T[]> {
    await this.#load();
    const relevant = this.#shards.filter((s) => {
      const sEnd = s.endDate ?? "9999-12-31";
      return s.startDate <= endDate && sEnd >= startDate;
    });
    if (relevant.length === 0) return [];
    if (relevant.length === 1) {
      const shard = relevant[0]!;
      const db = this.#resolveBinding(shard.binding);
      return createSession(db, bookmark).all<T>(query, params);
    }
    const results = await Promise.all(
      relevant.map((s) => {
        const db = this.#resolveBinding(s.binding);
        return createSession(db, bookmark).all<T>(query, params);
      }),
    );
    return results
      .flat()
      .sort((a, b) => {
        if (a.date !== b.date) return a.date < b.date ? 1 : -1;
        return a.id < b.id ? 1 : -1;
      });
  }

  /** Replace the in-memory registry and persist to KV. Admin-only path. */
  async updateRegistry(shards: LedgerShard[]): Promise<void> {
    this.#shards = shards;
    await this.cache.set(CacheService.ledgerRegistryKey(), shards);
  }

  #resolveBinding(name: string): D1Database {
    const db = this.bindings[name];
    if (!db) {
      throw new Error(
        `LedgerRouter: no binding '${name}' available — add it to wrangler.jsonc`,
      );
    }
    return db;
  }
}
