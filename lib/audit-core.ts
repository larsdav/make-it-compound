/**
 * Audit-log primitives that don't depend on Next.js runtime modules.
 *
 * Kept in its own file so the queue consumer worker (built by wrangler,
 * not Next.js) can import the same tamper-evident hash chain that
 * `lib/audit.ts` uses for app-side writes. Importing lib/audit.ts from
 * the consumer would pull in `next/server` + `next/headers`, which are
 * Next.js-only runtime imports and break the wrangler bundle.
 */

import type { D1Database } from "@cloudflare/workers-types";

const HEX = (b: Uint8Array) => Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
const GENESIS_HASH = "0".repeat(64);

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return HEX(new Uint8Array(hash));
}

interface CanonicalRow {
  id:            string;
  user_id:       string | null;
  action:        string;
  resource_type: string | null;
  resource_id:   string | null;
  success:       number;
  metadata:      string;
  created_at:    string;
}

/** Sorted-key JSON of the durable fields. Stable across runs and languages. */
function canonicalRowPayload(row: CanonicalRow): string {
  return JSON.stringify({
    id:            row.id,
    user_id:       row.user_id,
    action:        row.action,
    resource_type: row.resource_type,
    resource_id:   row.resource_id,
    success:       row.success,
    metadata:      row.metadata,
    created_at:    row.created_at,
  });
}

/** row_hash = SHA-256(canonical_payload + prev_hash) */
export async function computeRowHash(row: CanonicalRow, prevHash: string): Promise<string> {
  return sha256Hex(canonicalRowPayload(row) + prevHash);
}

/** Read the most recent row hash, or GENESIS for an empty log. */
export async function readLastHash(audit: D1Database): Promise<string> {
  const row = await audit
    .prepare("SELECT row_hash FROM audit_log WHERE row_hash IS NOT NULL ORDER BY created_at DESC LIMIT 1")
    .bind()
    .first<{ row_hash: string }>();
  return row?.row_hash ?? GENESIS_HASH;
}

export interface AuditCoreEntry {
  userId:        string | null;
  action:        string;
  resourceType?: string | null;
  resourceId?:   string | null;
  success?:      boolean;
  metadata?:     Record<string, unknown>;
  ip?:           string | null;
  userAgent?:    string | null;
}

/**
 * Insert an audit row with the proper tamper-evident hash chain.
 * Caller must pass in the DB_AUDIT binding — works from any worker context.
 */
export async function insertAuditRowWithEnv(
  audit: D1Database,
  entry: AuditCoreEntry,
): Promise<void> {
  const id         = crypto.randomUUID();
  const created_at = new Date().toISOString();
  const metadata   = JSON.stringify(entry.metadata ?? {});
  const success    = entry.success === false ? 0 : 1;

  const prevHash = await readLastHash(audit);
  const rowHash  = await computeRowHash(
    {
      id,
      user_id:       entry.userId,
      action:        entry.action,
      resource_type: entry.resourceType ?? null,
      resource_id:   entry.resourceId ?? null,
      success,
      metadata,
      created_at,
    },
    prevHash,
  );

  await audit
    .prepare(
      `INSERT INTO audit_log
         (id, user_id, action, resource_type, resource_id,
          ip_address, user_agent, success, metadata,
          created_at, prev_hash, row_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      entry.userId,
      entry.action,
      entry.resourceType ?? null,
      entry.resourceId ?? null,
      entry.ip ?? null,
      entry.userAgent ?? null,
      success,
      metadata,
      created_at,
      prevHash,
      rowHash,
    )
    .run();
}
