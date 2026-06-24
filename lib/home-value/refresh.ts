/**
 * Monthly home-value refresh sweep.
 *
 * Re-estimates every auto-sync-enabled property account and writes a fresh
 * `home_value_estimates` row (and the balance, unless the user has set a manual
 * override). Runs on the MAIN worker — the provider abstraction + encryption +
 * mutation helpers all read process.env / the OpenNext context, which the raw
 * consumer worker doesn't populate. The consumer's monthly dispatcher triggers
 * it over the MAIN_APP service binding (mirrors reap-entitlements).
 *
 * Bounded per run (HOME_VALUE_REFRESH_BATCH, default 500) and best-effort
 * per item — one provider failure never aborts the sweep.
 */

import type { D1Database, KVNamespace } from "@cloudflare/workers-types";
import { logger } from "@/lib/log";
import { invalidateAccountsForUser } from "@/lib/accounts-cache";
import {
  dbGetHomeValueAddress,
  dbApplyHomeValueRefresh,
} from "@/lib/mutations";
import { getHomeValueProvider, isHomeValueEnabled } from "@/lib/home-value";

const log = logger.child({ module: "cron.home-value-refresh" });

/** The slice of env this sweep needs. */
export interface HomeValueRefreshEnv {
  DB_CORE: D1Database;
  KV_CACHE: KVNamespace;
}

export interface HomeValueRefreshResult {
  scanned: number;
  updated: number;
  skippedOverride: number;
  failed: number;
  enabled: boolean;
}

function batchSize(): number {
  const raw = process.env.HOME_VALUE_REFRESH_BATCH;
  const n = raw ? parseInt(raw, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 500;
}

export async function runHomeValueRefresh(env: HomeValueRefreshEnv): Promise<HomeValueRefreshResult> {
  const result: HomeValueRefreshResult = { scanned: 0, updated: 0, skippedOverride: 0, failed: 0, enabled: isHomeValueEnabled() };
  if (!result.enabled) return result;

  let candidates: Array<{ id: string; user_id: string }> = [];
  try {
    const res = await env.DB_CORE
      .prepare(
        `SELECT id, user_id FROM accounts
          WHERE home_value_auto_sync = 1
            AND home_value_provider IS NOT NULL
            AND is_manual = 1 AND type = 'other' AND subtype = 'property'
          ORDER BY home_value_last_synced_at ASC
          LIMIT ?`,
      )
      .bind(batchSize())
      .all<{ id: string; user_id: string }>();
    candidates = res.results ?? [];
  } catch (err) {
    log.error("refresh_query_failed", { err });
    return result;
  }

  result.scanned = candidates.length;
  if (candidates.length === 0) return result;

  const provider = getHomeValueProvider();
  const touchedUsers = new Set<string>();

  for (const c of candidates) {
    try {
      const address = await dbGetHomeValueAddress(env.DB_CORE, c.user_id, c.id);
      if (!address) continue; // link cleared between query and read — skip
      const estimate = await provider.estimateByAddress({ line1: address });
      const updated = await dbApplyHomeValueRefresh(env.DB_CORE, c.user_id, c.id, estimate, provider.id, "auto");
      if (updated) {
        result.updated++;
        touchedUsers.add(c.user_id);
      } else {
        result.skippedOverride++;
      }
    } catch (err) {
      result.failed++;
      log.warn("refresh_item_failed", { accountId: c.id, err });
    }
  }

  // Bust the accounts cache once per affected user (balances changed).
  for (const userId of touchedUsers) {
    try {
      await invalidateAccountsForUser(userId, env as never);
    } catch (err) {
      log.warn("refresh_cache_bust_failed", { userId, err });
    }
  }

  log.info("refresh_complete", { ...result });
  return result;
}
