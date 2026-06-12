"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import SetupExpired from "@/components/errors/SetupExpired";
import type { BudgetMethodRestoreResponse } from "@/schemas/api/responses";

/**
 * The two paths off the restore-offer interstitial: restore the archived
 * setup (POST /api/budget-method/restore, then land on the dashboard fully
 * restored) or start the method's onboarding flow fresh.
 *
 * A custom-method restore can come back 409 `stale_buckets` (Gap 11): the
 * coach removed some of the snapshot's buckets from their live template
 * since the setup was archived. The setup still works (it runs on the
 * snapshot), so we show which buckets diverged and let the user restore
 * anyway — the re-POST carries { force: true }.
 */
export default function RestoreOfferActions({
  archivedSetupId,
  startFreshHref,
  methodName,
}: {
  archivedSetupId: string;
  startFreshHref: string;
  methodName: string;
}) {
  const router = useRouter();
  const [restoring, setRestoring] = useState(false);
  const [staleBucketNames, setStaleBucketNames] = useState<string[] | null>(null);
  const [expired, setExpired] = useState(false);

  async function handleRestore(force: boolean) {
    if (restoring) return;
    setRestoring(true);
    try {
      const res = await fetch("/api/budget-method/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archivedSetupId, force }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as
          | { error?: string; code?: string; issues?: string[] }
          | null;
        if (res.status === 409 && data?.code === "stale_buckets") {
          setStaleBucketNames(data.issues ?? []);
          setRestoring(false);
          return;
        }
        // The offer UI never shows setups past the 12-month cutoff, so this
        // only fires when the page sat open across the boundary (Gap 7) —
        // swap the actions for the "start fresh" path.
        if (res.status === 403 && data?.code === "setup_expired") {
          setExpired(true);
          setRestoring(false);
          return;
        }
        toast.error(data?.error ?? "Couldn't restore your previous setup. Please try again.");
        setRestoring(false);
        return;
      }
      const data = (await res.json()) as BudgetMethodRestoreResponse;
      router.push(data.redirectTo);
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
      setRestoring(false);
    }
  }

  if (expired) {
    return <SetupExpired methodName={methodName} startFreshHref={startFreshHref} />;
  }

  return (
    <div className="space-y-4">
      {staleBucketNames !== null && (
        <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 px-4 py-3" role="alert">
          <p className="text-sm font-semibold text-amber-800 dark:text-amber-200 mb-1">
            Your coach has updated their template
          </p>
          <p className="text-sm text-amber-800 dark:text-amber-200 leading-relaxed">
            {staleBucketNames.length > 0 ? (
              <>
                These buckets from your previous setup are no longer part of your coach&apos;s
                current template: <strong>{staleBucketNames.join(", ")}</strong>.{" "}
              </>
            ) : null}
            Your setup will still work exactly as you left it — it just won&apos;t match what
            your coach uses now. You can restore it anyway, or start fresh with the latest
            template.
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {staleBucketNames === null ? (
          <button
            type="button"
            onClick={() => void handleRestore(false)}
            disabled={restoring}
            className="px-5 py-2.5 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity disabled:opacity-50 min-h-[44px]"
          >
            {restoring ? "Restoring…" : "Restore my previous setup"}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void handleRestore(true)}
            disabled={restoring}
            className="px-5 py-2.5 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity disabled:opacity-50 min-h-[44px]"
          >
            {restoring ? "Restoring…" : "Restore anyway"}
          </button>
        )}
        <button
          type="button"
          onClick={() => router.push(startFreshHref)}
          disabled={restoring}
          className="px-5 py-2.5 rounded-xl text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors disabled:opacity-50 min-h-[44px]"
        >
          Start fresh
        </button>
      </div>
    </div>
  );
}
