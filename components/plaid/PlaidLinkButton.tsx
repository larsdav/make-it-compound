"use client";

/**
 * Plaid Link entry point.
 *
 * Three modes:
 *   • mode="create"  — connect a brand-new bank.
 *   • mode="reauth"  — re-authenticate an existing Item that flipped to
 *                      `needs_reauth` (pass its itemId).
 *   • mode="manage"  — open Account Select on an existing Item (pass its
 *                      itemId) so the user can add/remove individual accounts.
 *                      On success we DON'T exchange — we reconcile and hand the
 *                      removed accounts to `onManaged`.
 *
 * Lifecycle (create / reauth):
 *   1. Mount → POST /api/plaid/link-token/create → get link_token.
 *   2. Render the button. When clicked, open Plaid Link.
 *   3. On success → POST /api/plaid/exchange (creates plaid_items +
 *      accounts and enqueues the initial sync).
 *   4. router.refresh() so the page re-fetches the new accounts.
 *
 * Lifecycle (manage): step 3 instead POSTs
 *   /api/plaid/items/[itemId]/reconcile-accounts and calls onManaged with the
 *   detached accounts (so the caller can offer to delete their transactions).
 *
 * Link token fetch is lazy (button click) rather than on mount so we don't
 * burn tokens for users who never click. We pre-fetch only when the
 * component is rendered as the empty-state CTA (no accounts yet).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { usePlaidLink, type PlaidLinkOnSuccessMetadata, type PlaidLinkError } from "react-plaid-link";
import { toast } from "sonner";

/** An account detached by Account Select (manage mode). */
export interface ManagedRemovedAccount {
  id: string;
  name: string;
  mask: string | null;
  transactionCount: number;
}

interface Props {
  /** "create" for new banks, "reauth" for needs-reauth Items, "manage" for
   *  Account Select on an existing Item. */
  mode?:     "create" | "reauth" | "manage";
  /** Required when mode="reauth" or mode="manage". */
  itemId?:   string;
  /** Visible button label. */
  label?:    string;
  /** Tailwind classes for the button. */
  className?: string;
  /** Optional callback fired after successful exchange + sync enqueue. */
  onLinked?: (result: { itemId: string; institutionName: string | null }) => void;
  /** Fired after a successful manage-mode reconcile with the accounts that
   *  were detached (so the caller can offer to delete their transactions).
   *  Called with an empty array when nothing changed. */
  onManaged?: (removed: ManagedRemovedAccount[]) => void;
  /** When true, request the Link token on mount so the click feels instant. */
  prefetch?: boolean;
}

export function PlaidLinkButton({
  mode      = "create",
  itemId,
  label     = "Connect a bank",
  className = "px-4 py-2.5 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors disabled:opacity-50",
  onLinked,
  onManaged,
  prefetch  = false,
}: Props) {
  const router = useRouter();
  const [linkToken, setLinkToken] = useState<string | null>(null);
  const [loading,   setLoading]   = useState(false);
  const [exchanging, setExchanging] = useState(false);

  const fetchLinkToken = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/plaid/link-token/create", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify(
          mode === "reauth" ? { mode: "reauth", itemId }
          : mode === "manage" ? { mode: "manage", itemId }
          : { mode: "create" },
        ),
      });
      const json = await res.json() as { link_token?: string; error?: string };
      if (!res.ok || !json.link_token) {
        toast.error(json.error ?? "Could not start the bank connection flow.");
        setLinkToken(null);
        return null;
      }
      setLinkToken(json.link_token);
      return json.link_token;
    } finally {
      setLoading(false);
    }
  }, [mode, itemId]);

  // Prefetch is implemented in handleClick — fetching on mount would force
  // a token allocation for users who never click. Two clicks is fine; the
  // first click resolves the token while showing "Starting…", the second
  // opens Link instantly because `linkToken` is now set.
  void prefetch;

  const onSuccess = useCallback(async (publicToken: string, metadata: PlaidLinkOnSuccessMetadata) => {
    setExchanging(true);
    try {
      // Manage mode: the Item already exists and we don't get a new
      // public_token worth exchanging — the user just edited the account
      // selection. Reconcile our rows against Plaid and report what was
      // removed so the caller can offer to delete the transactions.
      if (mode === "manage") {
        const res = await fetch(`/api/plaid/items/${itemId}/reconcile-accounts`, { method: "POST" });
        const json = await res.json() as { removed?: ManagedRemovedAccount[]; error?: string };
        if (!res.ok) {
          toast.error(json.error ?? "Could not update your connected accounts.");
          return;
        }
        const removed = json.removed ?? [];
        if (removed.length === 0) toast.success("Connected accounts updated.");
        onManaged?.(removed);
        router.refresh();
        return;
      }
      const res = await fetch("/api/plaid/exchange", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({
          publicToken,
          institutionId:   metadata.institution?.institution_id ?? null,
          institutionName: metadata.institution?.name ?? null,
        }),
      });
      const json = await res.json() as {
        itemId?: string;
        institutionName?: string | null;
        accountCount?: number;
        reLinked?: boolean;
        error?: string;
      };
      if (!res.ok || !json.itemId) {
        toast.error(json.error ?? "Could not finish connecting your bank.");
        return;
      }
      if (json.reLinked) {
        toast.success("Bank already connected — refreshing transactions.");
      } else {
        toast.success(
          `Connected ${json.institutionName ?? "your bank"} (${json.accountCount ?? 0} account${json.accountCount === 1 ? "" : "s"}). Pulling your transactions…`,
        );
      }
      onLinked?.({ itemId: json.itemId, institutionName: json.institutionName ?? null });
      router.refresh();
    } finally {
      setExchanging(false);
      setLinkToken(null);   // Invalidate the spent token.
    }
  }, [router, onLinked, onManaged, mode, itemId]);

  const onExit = useCallback((err: PlaidLinkError | null) => {
    if (err && err.error_code !== "USER_EXITED") {
      toast.error(err.display_message ?? err.error_message ?? "Bank connection canceled.");
    }
    setLinkToken(null);
  }, []);

  const { open, ready } = usePlaidLink({
    token:   linkToken,
    onSuccess,
    onExit,
  });

  // Two-click bug fix: when the user clicks BEFORE we've fetched a token,
  // we set this flag, fetch the token, and let an effect open Link as
  // soon as `ready` flips true. Without this, the first click does nothing
  // because `open()` is bound to the previous (null) token.
  const wantsOpenRef = useRef(false);
  useEffect(() => {
    if (wantsOpenRef.current && ready && linkToken) {
      wantsOpenRef.current = false;
      open();
    }
  }, [ready, linkToken, open]);

  async function handleClick() {
    if (ready && linkToken) {
      open();
      return;
    }
    wantsOpenRef.current = true;
    if (!linkToken) await fetchLinkToken();
  }

  const disabled = loading || exchanging || (linkToken !== null && !ready);

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={disabled}
      aria-disabled={disabled}
      className={className}
    >
      {exchanging ? "Connecting…" : loading ? "Starting…" : label}
    </button>
  );
}
