"use client";

import { useRef, useState } from "react";
import { r2Url } from "@/lib/r2-public-url";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

interface Props {
  currentKey:  string | null;
  displayName: string;
}

/**
 * Upload/replace/remove the coach's directory avatar. Separate from the
 * personal sidebar avatar because the directory is a different audience —
 * coaches often want a more professional headshot for clients to see.
 */
export default function CoachAvatarUpload({ currentKey, displayName }: Props) {
  const router  = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy]         = useState(false);
  const [localKey, setLocalKey] = useState(currentKey);

  const fallbackInitial = displayName?.[0]?.toUpperCase() ?? "?";
  const avatarUrl = localKey ? r2Url(localKey) : null;

  async function handleFile(file: File) {
    if (file.size > 8 * 1024 * 1024)   { toast.error("Image is too large (8 MB max)"); return; }
    if (!file.type.startsWith("image/")) { toast.error("Please pick an image file");    return; }

    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("image", file);
      const res  = await fetch("/api/coach/avatar", { method: "POST", body: fd });
      const json = (await res.json().catch(() => ({}))) as { error?: string; key?: string };
      if (!res.ok) { toast.error(json.error ?? "Upload failed"); return; }
      setLocalKey(json.key ?? null);
      toast.success("Directory photo updated");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleRemove() {
    if (!localKey) return;
    if (!confirm("Remove your directory photo?")) return;
    setBusy(true);
    try {
      const res = await fetch("/api/coach/avatar", { method: "DELETE" });
      if (!res.ok) { toast.error("Failed to remove"); return; }
      setLocalKey(null);
      toast.success("Removed");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-4">
      {avatarUrl ? (
        <Image
          src={avatarUrl}
          alt={`${displayName || "Coach"} directory photo`}
          width={64}
          height={64}
          unoptimized
          className="w-16 h-16 rounded-full object-cover bg-stone-100 dark:bg-ink-750"
        />
      ) : (
        <div
          className="w-16 h-16 rounded-full bg-brand-green/10 text-brand-green font-bold grid place-items-center text-xl"
          aria-label={`Placeholder photo, initial ${fallbackInitial}`}
        >
          {fallbackInitial}
        </div>
      )}
      <div className="flex flex-col sm:flex-row gap-2">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={busy}
          aria-busy={busy}
          className="text-xs font-semibold text-white bg-brand-green dark:bg-pine-deep hover:bg-emerald-800 dark:hover:bg-evergreen rounded-xl px-4 py-2.5 min-h-[44px] transition-colors disabled:opacity-50"
        >
          {busy ? "Uploading…" : localKey ? "Change photo" : "Upload photo"}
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
