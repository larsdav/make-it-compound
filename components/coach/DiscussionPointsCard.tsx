"use client";

import { useEffect, useState } from "react";
import Card from "@/components/ui/Card";
import type { DiscussionPointResponse, DiscussionPointsResponse } from "@/schemas/api/responses";
import { broadcastDiscussionPoints, subscribeDiscussionPoints } from "./discussionPointsSync";

/**
 * 🔖 discussion points for one client — the session-prep flags a coach
 * toggles on the mobile coach screens OR the web ClientView rows
 * (DiscussionFlagButton). Coach-private, like session notes: admin bypass
 * never receives them (the page passes []).
 *
 * Here the coach works the list mid-session — check an item off (remove) or
 * clear the whole list after the call. Renders nothing when empty, and
 * subscribes to the page-level broadcast so a flag toggled in ClientView
 * appears (or disappears) here immediately.
 */
export default function DiscussionPointsCard({
  customerId,
  initialPoints,
}: {
  customerId: string;
  initialPoints: DiscussionPointResponse[];
}) {
  const [points, setPoints] = useState(initialPoints);
  const [busy, setBusy] = useState(false);

  useEffect(() => subscribeDiscussionPoints(setPoints), []);

  if (points.length === 0) return null;

  const mutate = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const r = await fetch(`/api/coach/clients/${customerId}/discussion-points`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
      });
      if (r.ok) {
        const data = (await r.json()) as DiscussionPointsResponse;
        setPoints(data.points);
        broadcastDiscussionPoints(data.points);
      }
    } catch {
      // Leave the list as-is — the flags are still on the server.
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card bordered className="p-6">
      <div className="flex items-center justify-between mb-1">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">
          🔖 Discussion points
        </h2>
        <button
          type="button"
          disabled={busy}
          onClick={() => void mutate({ all: true })}
          className="text-xs font-semibold text-gray-500 dark:text-ink-50/60 hover:text-brand-black dark:hover:text-ink-50 disabled:opacity-50"
        >
          Clear all
        </button>
      </div>
      <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-3 leading-relaxed">
        Flagged from the mobile app while prepping. Your client never sees these.
      </p>
      <ul className="divide-y divide-stone-100 dark:divide-white/8">
        {points.map((p) => (
          <li key={p.id} className="py-2.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-brand-black dark:text-ink-50 truncate">
                {p.label}
              </p>
              <p className="text-xs text-gray-500 dark:text-ink-50/60">
                {p.itemType === "category" ? "Budget category" : (p.detail ?? "Transaction")}
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void mutate({ itemType: p.itemType, itemId: p.itemId })}
              className="shrink-0 text-xs font-semibold text-gray-400 dark:text-ink-50/50 hover:text-brand-black dark:hover:text-ink-50 disabled:opacity-50"
              aria-label={`Remove discussion point ${p.label}`}
            >
              Done
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
