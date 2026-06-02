"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { confirmTransferPair, rejectTransferPair } from "./transfer-actions";

export default function SuggestedTransferActions({ pairId }: { pairId: string }) {
  const [pending, start] = useTransition();
  const router = useRouter();

  function onConfirm() {
    start(async () => {
      const res = await confirmTransferPair(pairId);
      if (res?.error) toast.error(res.error);
      else {
        toast.success("Marked as transfer");
        router.refresh();
      }
    });
  }

  function onReject() {
    start(async () => {
      const res = await rejectTransferPair(pairId);
      if (res?.error) toast.error(res.error);
      else {
        toast.success("Not a transfer — kept in spending");
        router.refresh();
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
        It&apos;s a transfer
      </button>
      <button
        type="button"
        onClick={onReject}
        disabled={pending}
        aria-busy={pending}
        className="rounded-md border border-neutral-300 bg-white px-2.5 py-1 text-xs font-medium text-neutral-700 hover:bg-neutral-50 focus:outline-none focus:ring-2 focus:ring-neutral-400 focus:ring-offset-1 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
      >
        Not a transfer
      </button>
    </div>
  );
}
