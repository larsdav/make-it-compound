"use client";

import { useRef, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { r2Url } from "@/lib/r2-public-url";

interface Props {
  isPro:      boolean;
  currentKey: string | null;
}

/**
 * Pro-tier white-label logo upload. Posts to /api/coach/brand-logo, which is
 * Pro-gated server-side. The logo replaces the "Make It Compound" wordmark in
 * connected clients' portal sidebar.
 */
export default function BrandLogoUpload({ isPro, currentKey }: Props) {
  const router   = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy]         = useState(false);
  const [localKey, setLocalKey] = useState(currentKey);

  const logoUrl = localKey ? r2Url(localKey) : null;

  async function handleFile(file: File) {
    if (file.size > 8 * 1024 * 1024)     { toast.error("Image is too large (8 MB max)"); return; }
    if (!file.type.startsWith("image/")) { toast.error("Please pick an image file");      return; }

    setBusy(true);
    // Hard timeout so a request that never resolves (e.g. a redirect to an
    // auth gate, or an unavailable transform binding) surfaces an error
    // instead of spinning on "Uploading…" forever.
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30_000);
    try {
      const fd = new FormData();
      fd.append("image", file);
      const res  = await fetch("/api/coach/brand-logo", { method: "POST", body: fd, signal: ctrl.signal });
      const json = (await res.json().catch(() => ({}))) as { error?: string; key?: string };
      if (!res.ok) { toast.error(json.error ?? "Upload failed"); return; }
      setLocalKey(json.key ?? null);
      toast.success("Logo updated");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof DOMException && err.name === "AbortError"
        ? "Upload timed out — please try again."
        : "Upload failed — check your connection and try again.");
    } finally {
      clearTimeout(timer);
      setBusy(false);
    }
  }

  async function handleRemove() {
    if (!localKey) return;
    if (!confirm("Remove your white-label logo?")) return;
    setBusy(true);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30_000);
    try {
      const res = await fetch("/api/coach/brand-logo", { method: "DELETE", signal: ctrl.signal });
      if (!res.ok) { toast.error("Failed to remove"); return; }
      setLocalKey(null);
      toast.success("Removed");
      router.refresh();
    } catch {
      toast.error("Failed to remove — please try again.");
    } finally {
      clearTimeout(timer);
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <span className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">Logo</span>
      <div className="flex items-center gap-4">
        <div className="h-12 w-40 rounded-lg border border-stone-200 dark:border-white/5 bg-stone-50 dark:bg-ink-900 grid place-items-center overflow-hidden shrink-0">
          {logoUrl ? (
            <Image
              src={logoUrl}
              alt="Brand logo preview"
              width={160}
              height={48}
              unoptimized
              priority
              className="max-h-10 w-auto object-contain"
            />
          ) : (
            <span className="text-xs text-gray-500 dark:text-ink-50/65">No logo</span>
          )}
        </div>
        <div className="flex flex-col sm:flex-row gap-2">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={busy || !isPro}
            aria-busy={busy}
            className="text-xs font-semibold text-white bg-brand-green dark:bg-pine-deep hover:bg-emerald-800 dark:hover:bg-evergreen rounded-xl px-4 py-2.5 min-h-[44px] transition-colors disabled:opacity-50"
          >
            {busy ? "Uploading…" : localKey ? "Change logo" : "Upload logo"}
          </button>
          {localKey && (
            <button
              type="button"
              onClick={handleRemove}
              disabled={busy}
              className="text-xs font-semibold text-rose-600 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300 rounded-xl px-4 py-2.5 min-h-[44px] transition-colors disabled:opacity-50"
            >
              Remove
            </button>
          )}
        </div>
      </div>
      <p className="text-[11px] text-gray-500 dark:text-ink-50/65">PNG or JPG · wide wordmark works best · scaled to 320px wide.</p>
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleFile(f);
          e.target.value = "";
        }}
      />
    </div>
  );
}
