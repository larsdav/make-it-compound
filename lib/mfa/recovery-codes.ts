/**
 * MFA recovery codes — issue/verify/consume.
 *
 * Supabase MFA doesn't ship recovery codes. We layer them ourselves:
 *  - 8 codes per user, each 10 chars of unambiguous base32 formatted as
 *    `XXXXX-XXXXX` (50 bits of entropy per code).
 *  - Each code is PBKDF2-SHA256 hashed with a per-code 16-byte salt at
 *    100k iterations. Stored as `iterations.saltHex.hashHex`.
 *  - Codes are single-use — consumeRecoveryCode atomically UPDATEs the
 *    consumed_at column with a guard clause so a replayed code can't
 *    grant two sessions.
 *
 * The plaintext codes are returned ONCE from issueRecoveryCodes() (and
 * regenerate). There is no "view current codes" surface — if the user
 * loses them, they must regenerate, which invalidates the old set.
 */

import type { D1Database } from "@cloudflare/workers-types";
import { logger } from "@/lib/log";

const log = logger.child({ module: "mfa.recovery-codes" });

// 32-char alphabet, no I/L/O/0/1 — minimizes transcription errors.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_BODY_LENGTH = 10;          // ~50 bits of entropy
const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const HASH_BYTES = 32;

export const RECOVERY_CODES_PER_USER = 8;

/** Generate one human-friendly code, formatted as `XXXXX-XXXXX`. */
function generateCode(): string {
  const buf = new Uint8Array(CODE_BODY_LENGTH);
  crypto.getRandomValues(buf);
  let body = "";
  for (let i = 0; i < CODE_BODY_LENGTH; i++) {
    body += ALPHABET[buf[i]! % ALPHABET.length];
  }
  return `${body.slice(0, 5)}-${body.slice(5)}`;
}

/** Normalize input — strip spaces, dashes, uppercase. */
export function normalizeCode(input: string): string {
  return input.replace(/[\s-]/g, "").toUpperCase();
}

function hex(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of arr) s += b.toString(16).padStart(2, "0");
  return s;
}

function fromHex(s: string): Uint8Array {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
  return out;
}

async function pbkdf2(code: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(normalizeCode(code)),
    { name: "PBKDF2" },
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    // Cast salt to BufferSource — TS strict mode flags the parameterized
    // Uint8Array<ArrayBufferLike> as not compatible with WebCrypto's
    // BufferSource at compile-time even though it's identical at runtime.
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    key,
    HASH_BYTES * 8,
  );
  return new Uint8Array(bits);
}

/** Constant-time byte-array comparison. */
function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

async function hashCode(code: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const hash = await pbkdf2(code, salt, PBKDF2_ITERATIONS);
  return `${PBKDF2_ITERATIONS}.${hex(salt)}.${hex(hash)}`;
}

async function verifyAgainstHash(code: string, stored: string): Promise<boolean> {
  const parts = stored.split(".");
  if (parts.length !== 3) return false;
  const iterations = parseInt(parts[0]!, 10);
  if (!Number.isFinite(iterations) || iterations < 1000) return false;
  const salt = fromHex(parts[1]!);
  const expected = fromHex(parts[2]!);
  const actual = await pbkdf2(code, salt, iterations);
  return constantTimeEqual(actual, expected);
}

/**
 * Generate + persist a fresh set of recovery codes for a user. Returns
 * the plaintext codes — caller MUST display them once and then discard.
 *
 * If `replaceExisting` is true (default), all of the user's prior unused
 * codes are deleted first. Used codes (consumed_at IS NOT NULL) are kept
 * for audit history.
 */
export async function issueRecoveryCodes(
  db: D1Database,
  userId: string,
  opts: { replaceExisting?: boolean } = {},
): Promise<string[]> {
  const replaceExisting = opts.replaceExisting ?? true;

  const plaintexts: string[] = [];
  const rows: { id: string; hash: string }[] = [];
  for (let i = 0; i < RECOVERY_CODES_PER_USER; i++) {
    const code = generateCode();
    plaintexts.push(code);
    rows.push({ id: crypto.randomUUID(), hash: await hashCode(code) });
  }

  const stmts = [];
  if (replaceExisting) {
    stmts.push(
      db.prepare(
        "DELETE FROM mfa_recovery_codes WHERE user_id = ? AND consumed_at IS NULL",
      ).bind(userId),
    );
  }
  for (const row of rows) {
    stmts.push(
      db.prepare(
        "INSERT INTO mfa_recovery_codes (id, user_id, code_hash) VALUES (?, ?, ?)",
      ).bind(row.id, userId, row.hash),
    );
  }
  await db.batch(stmts);

  log.info("recovery_codes_issued", { userId, count: RECOVERY_CODES_PER_USER, replaceExisting });
  return plaintexts;
}

/**
 * Attempt to consume one recovery code for the user. Returns true on
 * success (code matched + marked consumed atomically), false on no
 * match or already-used.
 */
export async function consumeRecoveryCode(
  db: D1Database,
  userId: string,
  code: string,
): Promise<boolean> {
  const normalized = normalizeCode(code);
  // Basic shape gate — 10 base32 chars after normalization.
  if (normalized.length !== CODE_BODY_LENGTH) return false;
  if (!/^[A-Z2-9]+$/.test(normalized)) return false;

  const { results = [] } = await db
    .prepare(
      "SELECT id, code_hash FROM mfa_recovery_codes " +
      "WHERE user_id = ? AND consumed_at IS NULL",
    )
    .bind(userId)
    .all<{ id: string; code_hash: string }>();

  for (const row of results) {
    if (await verifyAgainstHash(normalized, row.code_hash)) {
      // Atomic mark-as-consumed. If another request raced us and won,
      // the WHERE clause's `consumed_at IS NULL` fails and we treat
      // this attempt as a miss — same as any other replay.
      const update = await db
        .prepare(
          "UPDATE mfa_recovery_codes SET consumed_at = datetime('now') " +
          "WHERE id = ? AND consumed_at IS NULL",
        )
        .bind(row.id)
        .run();
      const changes = (update.meta as { changes?: number } | undefined)?.changes ?? 0;
      if (changes > 0) {
        log.info("recovery_code_consumed", { userId });
        return true;
      }
      // Race: another request already consumed this code.
      log.warn("recovery_code_replay", { userId });
      return false;
    }
  }
  log.warn("recovery_code_invalid", { userId });
  return false;
}

/** How many unused recovery codes the user has. UI uses this to warn
 *  the user when they're running low. */
export async function unusedRecoveryCodeCount(
  db: D1Database,
  userId: string,
): Promise<number> {
  const row = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM mfa_recovery_codes " +
      "WHERE user_id = ? AND consumed_at IS NULL",
    )
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** Wipe all recovery codes for a user (used during account deletion). */
export async function deleteAllRecoveryCodes(
  db: D1Database,
  userId: string,
): Promise<void> {
  await db
    .prepare("DELETE FROM mfa_recovery_codes WHERE user_id = ?")
    .bind(userId)
    .run();
}
