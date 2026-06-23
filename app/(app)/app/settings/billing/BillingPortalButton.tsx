"use client";

import { useState } from "react";
import Alert from "@/components/ui/Alert";
import Button from "@/components/ui/Button";

export default function BillingPortalButton({ disabled }: { disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function open() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/billing/portal", { method: "POST" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError((data as { error?: string }).error ?? "Could not open billing portal.");
        setBusy(false);
        return;
      }
      const { url } = (await res.json()) as { url?: string };
      if (url) window.location.href = url;
      else setBusy(false);
    } catch {
      setError("Something went wrong. Please try again.");
      setBusy(false);
    }
  }

  return (
    <div>
      <Button
        type="button"
        onClick={open}
        disabled={busy || disabled}
        variant="primary"
        size="sm"
        loading={busy}
      >
        {busy ? "Opening…" : "Manage billing"}
      </Button>
      {error && (
        <div className="mt-2">
          <Alert variant="danger">{error}</Alert>
        </div>
      )}
    </div>
  );
}
