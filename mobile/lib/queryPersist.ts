/**
 * On-disk persistence for the TanStack Query cache.
 *
 * Without this the cache is memory-only: every cold start (and every time iOS
 * evicts the backgrounded app) wipes it, so the user re-sees skeletons for
 * data that hasn't changed since yesterday. Persisting it lets a cold start
 * hydrate instantly from disk and refetch in the background — the "fill in,
 * don't replace" skeleton philosophy extended across launches. The realtime
 * invalidation socket (hooks/useRealtime.ts) then corrects anything stale the
 * moment it connects.
 *
 * Storage is ENCRYPTED MMKV — the dehydrated cache contains financial data, so
 * it must not sit in plaintext in the app sandbox. The AES key is generated
 * once per install and kept in expo-secure-store (keychain/keystore), never in
 * MMKV itself.
 *
 * Per-user isolation is the `buster` (see _layout.tsx): it embeds the signed-in
 * user id, so a different account's persisted blob is discarded rather than
 * restored. clearPersistedCache() additionally wipes on explicit sign-out.
 */
import { createMMKV, type MMKV } from "react-native-mmkv";
import { createSyncStoragePersister } from "@tanstack/query-sync-storage-persister";
import type { Persister } from "@tanstack/react-query-persist-client";
import * as SecureStore from "expo-secure-store";
import * as Crypto from "expo-crypto";
import * as Sentry from "@sentry/react-native";
import { queryClient } from "./queryClient";

/** secure-store slot for the MMKV AES key (install-scoped, not user-scoped). */
const ENCRYPTION_KEY_SLOT = "mic-query-cache-key";
/** The single MMKV entry the persister reads/writes the dehydrated cache to. */
const CACHE_KEY = "mic-rq-cache";

let storage: MMKV | null = null;
let persister: Persister | null = null;

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function getOrCreateEncryptionKey(): Promise<string> {
  const existing = await SecureStore.getItemAsync(ENCRYPTION_KEY_SLOT);
  if (existing) return existing;
  const key = toHex(Crypto.getRandomBytes(32)); // 64 hex chars / 256-bit
  await SecureStore.setItemAsync(ENCRYPTION_KEY_SLOT, key);
  return key;
}

/**
 * Build the encrypted on-disk persister. Called once at root before mounting
 * PersistQueryClientProvider. Returns null on any failure (e.g. keychain
 * unavailable) — the app then runs memory-only, never blocked on persistence.
 */
export async function initQueryPersister(): Promise<Persister | null> {
  if (persister) return persister;
  try {
    const encryptionKey = await getOrCreateEncryptionKey();
    storage = createMMKV({ id: "rq-cache", encryptionKey });
    const mmkv = storage;
    persister = createSyncStoragePersister({
      key: CACHE_KEY,
      // Coalesce the frequent dehydrate writes a busy session produces.
      throttleTime: 1000,
      storage: {
        getItem: (k) => mmkv.getString(k) ?? null,
        setItem: (k, v) => mmkv.set(k, v),
        removeItem: (k) => mmkv.remove(k),
      },
    });
    return persister;
  } catch (err) {
    Sentry.captureException(err);
    return null;
  }
}

/**
 * Wipe both the in-memory and on-disk query cache. Called on sign-out so one
 * account's financial data never lingers on disk (the `buster` already blocks
 * cross-user RESTORE; this is the privacy belt-and-suspenders for an explicit
 * logout).
 */
export function clearPersistedCache(): void {
  queryClient.clear();
  storage?.remove(CACHE_KEY);
}
