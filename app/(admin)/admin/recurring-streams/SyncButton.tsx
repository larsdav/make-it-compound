"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";

/**
 * One-click trigger for POST /api/plaid/recurring/sync. Syncs the signed-in
 * admin's OWN connected banks (the endpoint is caller-scoped) and refreshes
 * the table. The QA loop: link a bank on this account → click → see Plaid's
 * detected streams appear. Cookie-authenticated, so no token needed.
 */
export default function SyncButton() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function trigger() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/plaid/recurring/sync", {
        method:      "POST",
        credentials: "include",
        headers:     { "Content-Type": "application/json" },
        body:        JSON.stringify({}), // omit itemId → sync all my items
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean; itemsSynced?: number; upserted?: number; tombstoned?: number; error?: string;
      };
      if (!res.ok || !data.ok) {
        setMsg(data.error ?? `Failed (HTTP ${res.status})`);
      } else {
        setMsg(`Synced ${data.itemsSynced ?? 0} item(s) · ${data.upserted ?? 0} streams · ${data.tombstoned ?? 0} ended`);
        startTransition(() => router.refresh());
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-3">
      <Button
        onClick={trigger}
        disabled={busy || pending}
        variant="primary"
        size="sm"
        loading={busy || pending}
      >
        {busy || pending ? "Syncing…" : "Sync my streams"}
      </Button>
      {msg && <span className="text-xs text-gray-500 dark:text-ink-50/65">{msg}</span>}
    </div>
  );
}
