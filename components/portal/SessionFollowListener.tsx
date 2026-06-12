"use client";

/**
 * Live session mode — client side (2026-06-12).
 *
 * Listens for `mic:session-nav` events (dispatched by useNotificationStream
 * when the coach pushes a screen during a call) and either:
 *   • first push of the session → a toast asking to follow ("Follow along" /
 *     dismiss), with a "follow for the rest of this session" memory once
 *     accepted, or
 *   • already following → navigates immediately.
 *
 * View-state only: the coach can only point at allowlisted /app routes —
 * the path is re-validated here so a compromised payload can never push the
 * client off-app. Follow consent is per-tab and resets on reload.
 */

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

const ALLOWED_PREFIXES = [
  "/app",
] as const;

function safePath(path: string): string | null {
  if (!path.startsWith("/")) return null;
  if (path.startsWith("//")) return null;
  return ALLOWED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`)) ? path : null;
}

export default function SessionFollowListener() {
  const router = useRouter();
  const following = useRef(false);

  useEffect(() => {
    function onNav(ev: Event) {
      const detail = (ev as CustomEvent).detail as { path?: string; coachName?: string | null };
      const path = detail?.path ? safePath(detail.path) : null;
      if (!path) return;

      if (following.current) {
        router.push(path);
        return;
      }

      const who = detail.coachName ?? "Your coach";
      toast(`${who} wants to look at this with you`, {
        description: "Follow along during your session — your screen moves with theirs.",
        duration: 20_000,
        action: {
          label: "Follow Along",
          onClick: () => {
            following.current = true;
            router.push(path);
          },
        },
      });
    }

    window.addEventListener("mic:session-nav", onNav);
    return () => window.removeEventListener("mic:session-nav", onNav);
  }, [router]);

  return null;
}
