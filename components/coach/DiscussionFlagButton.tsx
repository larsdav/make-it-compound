"use client";

import { useEffect, useState } from "react";
import type { DiscussionPointResponse, DiscussionPointsResponse } from "@/schemas/api/responses";
import { broadcastDiscussionPoints, subscribeDiscussionPoints } from "./discussionPointsSync";

/**
 * 🔖 toggle for one client item (budget category / transaction) — the web
 * counterpart of the mobile coach screens' flag affordance, embedded in the
 * server-rendered ClientView rows. Coach-private; the page never renders it
 * for admin bypass.
 *
 * `initiallyFlagged` seeds from the RSC fetch; after any mutation on the
 * page (this button, another button, the sidebar card) the broadcast list
 * becomes the source of truth, keeping every widget consistent.
 */
export default function DiscussionFlagButton({
  customerId,
  itemType,
  itemId,
  label,
  detail,
  initiallyFlagged,
}: {
  customerId: string;
  itemType: DiscussionPointResponse["itemType"];
  itemId: string;
  label: string;
  detail?: string | null;
  initiallyFlagged: boolean;
}) {
  const [points, setPoints] = useState<DiscussionPointResponse[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => subscribeDiscussionPoints(setPoints), []);

  const flagged = points
    ? points.some((p) => p.itemType === itemType && p.itemId === itemId)
    : initiallyFlagged;

  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/coach/clients/${customerId}/discussion-points`, {
        method: flagged ? "DELETE" : "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          flagged ? { itemType, itemId } : { itemType, itemId, label, detail: detail ?? null },
        ),
        cache: "no-store",
      });
      if (r.ok) {
        const data = (await r.json()) as DiscussionPointsResponse;
        broadcastDiscussionPoints(data.points);
      }
    } catch {
      // Leave the flag as-is — the server state is unchanged on failure.
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void toggle()}
      disabled={busy}
      aria-pressed={flagged}
      aria-label={
        flagged ? `Remove discussion point for ${label}` : `Flag ${label} as a discussion point`
      }
      title={flagged ? "Remove discussion point" : "Flag as a discussion point"}
      className={`shrink-0 text-base leading-none transition-opacity disabled:opacity-40 ${
        flagged ? "opacity-100" : "opacity-25 hover:opacity-60"
      }`}
    >
      🔖
    </button>
  );
}
