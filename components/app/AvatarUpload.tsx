"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import UserAvatar from "./UserAvatar";

interface Props {
  currentAvatarKey: string | null;
  email:            string;
  fullName:         string | null;
}

export default function AvatarUpload({ currentAvatarKey, email, fullName }: Props) {
  const router      = useRouter();
  const inputRef    = useRef<HTMLInputElement>(null);
  const [busy, setBusy]               = useState(false);
  // Local preview so the new avatar appears instantly on success without
  // waiting for router.refresh() to hydrate the new key.
  const [localKey, setLocalKey] = useState(currentAvatarKey);

  function pickFile() { inputRef.current?.click(); }

  async function handleFile(file: File) {
    if (file.size > 8 * 1024 * 1024) { toast.error("Image is too large (8 MB max)"); return; }
    if (!file.type.startsWith("image/")) { toast.error("Please pick an image file"); return; }

    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("image", file);
      const res = await fetch("/api/profile/avatar", { method: "POST", body: fd });
      const json = (await res.json().catch(() => ({}))) as { error?: string; key?: string };
      if (!res.ok) { toast.error(json.error ?? "Upload failed"); return; }
      setLocalKey(json.key ?? null);
      toast.success("Avatar updated");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleRemove() {
    if (!localKey) return;
    if (!confirm("Remove your profile picture?")) return;
    setBusy(true);
    try {
      const res = await fetch("/api/profile/avatar", { method: "DELETE" });
      if (!res.ok) { toast.error("Failed to remove"); return; }
      setLocalKey(null);
      toast.success("Avatar removed");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-4">
      <UserAvatar avatarKey={localKey} email={email} name={fullName} size={64} />
      <div className="flex flex-col sm:flex-row gap-2">
        <button
          type="button"
          onClick={pickFile}
          disabled={busy}
          className="text-xs font-semibold text-white bg-brand-green dark:bg-pine-deep hover:bg-emerald-800 dark:hover:bg-evergreen rounded-xl px-4 py-2 transition-colors disabled:opacity-50"
        >
          {busy ? "Uploading…" : localKey ? "Change Picture" : "Upload Picture"}
        </button>
        {localKey && (
          <button
            type="button"
            onClick={handleRemove}
            disabled={busy}
            className="text-xs font-semibold text-rose-600 hover:text-rose-700 rounded-xl px-4 py-2 transition-colors disabled:opacity-50"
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
          e.target.value = ""; // allow re-uploading the same file
        }}
      />
    </div>
  );
}
