"use client";

/**
 * Settings panel for managing read-only household share links. Lets the
 * user create up to 3 active links, copy any to the clipboard, see when
 * each was last opened, and revoke when they're done.
 *
 * Data is server-rendered into `initialLinks`; mutations roll over to
 * `/api/share/*` and refresh local state in place so the user never has
 * to reload the settings page.
 */

import { useState } from "react";
import { toast } from "sonner";

interface ShareLink {
  id:             string;
  label:          string | null;
  expiresAt:      string;
  createdAt:      string;
  lastViewedAt:   string | null;
  url:            string;
}

interface Props {
  initialLinks: ShareLink[];
  maxLinks:     number;
}

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function HouseholdSharePanel({ initialLinks, maxLinks }: Props) {
  const [links, setLinks] = useState<ShareLink[]>(initialLinks);
  const [label, setLabel] = useState("");
  const [creating, setCreating] = useState(false);

  async function create() {
    setCreating(true);
    try {
      const res = await fetch("/api/share/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: label.trim() || undefined }),
      });
      const json = await res.json() as { shareUrl?: string; expiresAt?: string; error?: string };
      if (!res.ok || !json.shareUrl || !json.expiresAt) {
        toast.error(json.error ?? "Could not create share link");
        return;
      }
      const shareUrl  = json.shareUrl;
      const expiresAt = json.expiresAt;
      const id = shareUrl.split("/").pop()!;
      setLinks((prev) => [
        ...prev,
        {
          id,
          label:        label.trim() || null,
          expiresAt,
          createdAt:    new Date().toISOString(),
          lastViewedAt: null,
          url:          shareUrl,
        },
      ]);
      setLabel("");
      toast.success("Share link created");
    } finally {
      setCreating(false);
    }
  }

  async function revoke(id: string) {
    const previous = links;
    setLinks((p) => p.filter((l) => l.id !== id));
    const res = await fetch(`/api/share/${id}`, { method: "DELETE" });
    if (!res.ok) {
      setLinks(previous);
      toast.error("Could not revoke link");
      return;
    }
    toast.success("Link revoked");
  }

  function copy(url: string) {
    void navigator.clipboard.writeText(url);
    toast.success("Link copied to clipboard");
  }

  const atCap = links.length >= maxLinks;

  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none p-6">
      <h2 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-1">Share with Household</h2>
      <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-5">
        Generate a read-only link your partner can open in any browser — no account needed.
        Shows the current month&apos;s budget summary only (no individual transactions).
      </p>

      <div className="space-y-3 mb-6">
        {links.length === 0 && (
          <p className="text-sm text-gray-400 italic">No active share links.</p>
        )}
        {links.map((l) => (
          <div key={l.id} className="border border-stone-200 dark:border-white/5 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-brand-black dark:text-ink-50 truncate">
                {l.label ?? "Untitled link"}
              </p>
              <p className="text-xs text-gray-500 dark:text-ink-50/65">
                Created {fmtDate(l.createdAt)} · Expires {fmtDate(l.expiresAt)}
                {l.lastViewedAt ? ` · Last viewed ${fmtDate(l.lastViewedAt)}` : " · Never opened"}
              </p>
              <p className="text-xs text-gray-400 font-mono truncate mt-1">{l.url}</p>
            </div>
            <div className="flex flex-wrap gap-2 shrink-0">
              <button
                onClick={() => copy(l.url)}
                title="Copy link (full budget view)"
                className="px-3 py-1.5 text-xs font-semibold border border-stone-200 dark:border-white/5 rounded-lg hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors"
              >
                Copy
              </button>
              <button
                onClick={() => copy(`${l.url}?view=teen`)}
                title="Copy teen-friendly link (simplified view for kids)"
                className="px-3 py-1.5 text-xs font-semibold border border-purple-200 dark:border-purple-900/40 text-purple-600 dark:text-purple-300 rounded-lg hover:bg-purple-50 dark:hover:bg-purple-950/30 transition-colors"
              >
                Teen view
              </button>
              <button
                onClick={() => revoke(l.id)}
                className="px-3 py-1.5 text-xs font-semibold text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-900/40 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors"
              >
                Revoke
              </button>
            </div>
          </div>
        ))}
      </div>

      {!atCap ? (
        <div className="border-t border-stone-100 dark:border-white/8 pt-5">
          <label htmlFor="share-label" className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
            Create New Link
          </label>
          <div className="flex gap-2">
            <input
              id="share-label"
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              maxLength={50}
              placeholder="Label (e.g. 'For Sarah')"
              className="flex-1 px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
            />
            <button
              onClick={create}
              disabled={creating}
              className="px-4 py-2 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors disabled:opacity-50"
            >
              {creating ? "Creating…" : "Create Link"}
            </button>
          </div>
        </div>
      ) : (
        <p className="text-xs text-gray-500 dark:text-ink-50/65">
          You&apos;re at the {maxLinks}-link maximum. Revoke one to create another.
        </p>
      )}
    </section>
  );
}
