/**
 * Persisted ✕-dismissals for the bulk-categorize suggestion banner
 * (2026-07-01 — the ✕ used to be a no-op, so a dismissed merchant popped
 * back on every mount). A dismissal is permanent per merchant, stored in
 * SecureStore as a small JSON map { merchant: dismissedAtMs }.
 *
 * SecureStore values are capped at 2048 bytes, so the map is bounded to the
 * MAX_DISMISSALS most recent merchants — evicting the oldest dismissal
 * merely lets that merchant's suggestion resurface, never breaks anything.
 * Corrupt/legacy blobs read as empty (fail-open to "show suggestions").
 */

import * as SecureStore from "expo-secure-store";

const KEY = "mic-bulk-suggestion-dismissed";
export const MAX_DISMISSALS = 30;

export type DismissalMap = Record<string, number>;

/** Pure: parse a stored blob, tolerating corruption and legacy shapes. */
export function parseDismissals(raw: string | null): DismissalMap {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: DismissalMap = {};
    for (const [merchant, at] of Object.entries(parsed)) {
      if (typeof at === "number" && Number.isFinite(at)) out[merchant] = at;
    }
    return out;
  } catch {
    return {};
  }
}

/** Pure: add a merchant, evicting the OLDEST entries beyond the cap. */
export function addDismissal(
  map: DismissalMap,
  merchant: string,
  now: number,
  max = MAX_DISMISSALS,
): DismissalMap {
  const next: DismissalMap = { ...map, [merchant]: now };
  const entries = Object.entries(next).sort((a, b) => b[1] - a[1]); // newest first
  return Object.fromEntries(entries.slice(0, max));
}

/** The dismissed-merchant set for the suggestion finder. Never throws. */
export async function loadDismissedMerchants(): Promise<Set<string>> {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    return new Set(Object.keys(parseDismissals(raw)));
  } catch {
    return new Set();
  }
}

/** Persist a new dismissal. Best-effort — never throws. */
export async function dismissMerchant(merchant: string): Promise<void> {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    const next = addDismissal(parseDismissals(raw), merchant, Date.now());
    await SecureStore.setItemAsync(KEY, JSON.stringify(next));
  } catch {
    // Storage hiccup → the dismissal lasts this session only.
  }
}
