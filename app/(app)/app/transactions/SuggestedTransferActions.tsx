"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { confirmTransferPair, rejectTransferPair } from "./transfer-actions";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

export default function SuggestedTransferActions({ pairId }: { pairId: string }) {
  const [pending, start] = useTransition();
  const router = useRouter();

  function onConfirm() {
    start(async () => {
      try {
        const res = await confirmTransferPair(pairId);
        if (res?.error) toast.error(res.error);
        else {
          toast.success("Marked as transfer");
          router.refresh();
        }
      } catch (err) {
        logClientError("transactions.transfer_confirm_failed", err, { module: "app.transfer-suggestions" });
        toastActionError(err, "Couldn't mark it as a transfer. Check your connection and try again.");
      }
    });
  }

  function onReject() {
    start(async () => {
      try {
        const res = await rejectTransferPair(pairId);
        if (res?.error) toast.error(res.error);
        else {
          toast.success("Not a transfer — kept in spending");
          router.refresh();
        }
      } catch (err) {
        logClientError("transactions.transfer_reject_failed", err, { module: "app.transfer-suggestions" });
        toastActionError(err, "Couldn't save that. Check your connection and try again.");
      }
    });
  }

  return (
    <div className="flex shrink-0 gap-2">
      <button
        type="button"
        onClick={onConfirm}
        disabled={pending}
        aria-busy={pending}
        className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:ring-offset-1 disabled:opacity-50"
      >
        It&apos;s a Transfer
      </button>
      <button
        type="button"
        onClick={onReject}
        disabled={pending}
        aria-busy={pending}
        className="rounded-md border border-neutral-300 bg-white px-2.5 py-1 text-xs font-medium text-neutral-700 hover:bg-neutral-50 focus:outline-none focus:ring-2 focus:ring-neutral-400 focus:ring-offset-1 disabled:opacity-50 dark:border-white/5 dark:bg-ink-750 dark:text-ink-50 dark:hover:bg-ink-700"
      >
        Not a Transfer
      </button>
    </div>
  );
}
