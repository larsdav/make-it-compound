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
import Dialog from "@/components/ui/Dialog";

/** An account detached by Account Select (manage mode). */
export interface ManagedRemovedAccount {
  id: string;
  name: string;
  mask: string | null;
  transactionCount: number;
}

/** Payload from a 409 `household_duplicate` — a household member already
 *  connected this account. */
interface DuplicatePrompt {
  institutionName: string | null;
  ownerName: string;
  accounts: { name: string; mask: string | null }[];
  /** Held so "Connect anyway" can re-exchange with confirmDuplicate=true. */
  publicToken: string;
  institutionId: string | null;
  metaInstitutionName: string | null;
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
  const [dupPrompt, setDupPrompt] = useState<DuplicatePrompt | null>(null);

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

  // Exchange the public token. On a 409 `household_duplicate` (a household
  // member already connected this exact account) we open a confirm dialog
  // instead of erroring — the user can skip (it's already in their shared
  // view) or "Connect anyway", which re-exchanges with confirmDuplicate=true.
  const exchange = useCallback(async (
    publicToken: string,
    institutionId: string | null,
    metaInstitutionName: string | null,
    confirmDuplicate: boolean,
  ) => {
    const res = await fetch("/api/plaid/exchange", {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({
        publicToken,
        institutionId,
        institutionName: metaInstitutionName,
        ...(confirmDuplicate ? { confirmDuplicate: true } : {}),
      }),
    });
    const json = await res.json() as {
      itemId?: string;
      institutionName?: string | null;
      accountCount?: number;
      reLinked?: boolean;
      error?: string;
      code?: string;
      duplicate?: {
        institutionName: string | null;
        ownerName: string;
        accounts: { name: string; mask: string | null }[];
      };
    };
    if (res.status === 409 && json.code === "household_duplicate" && json.duplicate) {
      setDupPrompt({
        institutionName: json.duplicate.institutionName,
        ownerName:       json.duplicate.ownerName,
        accounts:        json.duplicate.accounts,
        publicToken,
        institutionId,
        metaInstitutionName,
      });
      return;
    }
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
  }, [router, onLinked]);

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
      const institutionId   = metadata.institution?.institution_id ?? null;
      const metaInstitutionName = metadata.institution?.name ?? null;
      await exchange(publicToken, institutionId, metaInstitutionName, false);
    } finally {
      setExchanging(false);
      setLinkToken(null);   // Invalidate the spent token.
    }
  }, [router, onManaged, mode, itemId, exchange]);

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

  async function connectAnyway() {
    if (!dupPrompt) return;
    const p = dupPrompt;
    setDupPrompt(null);
    setExchanging(true);
    try {
      await exchange(p.publicToken, p.institutionId, p.metaInstitutionName, true);
    } finally {
      setExchanging(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        disabled={disabled}
        aria-disabled={disabled}
        className={className}
      >
        {exchanging ? "Connecting…" : loading ? "Starting…" : label}
      </button>

      <Dialog
        open={dupPrompt !== null}
        onClose={() => setDupPrompt(null)}
        title={`${dupPrompt?.ownerName ?? "Someone"} already connected this account`}
        footer={
          <>
            <button
              type="button"
              onClick={() => setDupPrompt(null)}
              className="px-4 py-2 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:bg-brand-green/90 transition-colors"
            >
              Skip — it&apos;s already shared
            </button>
            <button
              type="button"
              onClick={connectAnyway}
              className="px-4 py-2 rounded-xl text-sm font-semibold text-sage hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors"
            >
              Connect anyway
            </button>
          </>
        }
      >
        <p className="mb-3">
          {dupPrompt?.institutionName ?? "This bank"}
          {dupPrompt?.accounts.length
            ? ` (${dupPrompt.accounts.map((a) => (a.mask ? `••${a.mask}` : a.name)).join(", ")})`
            : ""}{" "}
          is already in your shared household view, so you don&apos;t need to connect it again.
        </p>
        <p className="text-sage">
          You&apos;ll keep seeing it as long as {dupPrompt?.ownerName ?? "they"} keep it connected and
          you&apos;re both in the household. Connect it yourself only if you want your own connection.
        </p>
      </Dialog>
    </>
  );
}
