import { useEffect, useRef } from "react";
import { DeviceEventEmitter } from "react-native";
import { router } from "expo-router";
import { useToast } from "../components/ui";
import { SESSION_NAV_EVENT } from "./useRealtime";

/**
 * Live session mode — client side (mobile mirror of
 * components/portal/SessionFollowListener.tsx, 2026-07-01).
 *
 * Listens for SESSION_NAV_EVENT emitted by useRealtime when the coach
 * pushes a screen during a call. Behaviour mirrors the web exactly:
 *   • first push of the session → toast asking "Follow along?" with an
 *     Accept action; follow consent is per-session (resets on remount).
 *   • already following → navigate immediately.
 *
 * Path validation: only allowlisted /app paths are ever followed, mapped
 * to their mobile expo-router equivalents. A compromised payload can never
 * push the client outside the app zone.
 */

/** Maps web /app paths to mobile expo-router hrefs. */
const PATH_MAP: Record<string, string> = {
  "/app":              "/(app)/",
  "/app/budget":       "/(app)/budget",
  "/app/transactions": "/(app)/transactions",
  "/app/goals":        "/(app)/goals",
  "/app/bills":        "/(app)/bills",
  "/app/reports":      "/(app)/reports",
  "/app/analytics":    "/(app)/analytics",
  "/app/forecast":     "/(app)/forecast",
};

function mobileHref(webPath: string): string | null {
  return PATH_MAP[webPath] ?? null;
}

export function useSessionFollow(enabled: boolean): void {
  const toast = useToast();
  const following = useRef(false);

  // Reset consent when the hook remounts (app restart / layout remount).
  useEffect(() => {
    following.current = false;
  }, []);

  useEffect(() => {
    if (!enabled) return;

    const sub = DeviceEventEmitter.addListener(
      SESSION_NAV_EVENT,
      (detail: { path?: string; coachName?: string | null }) => {
        const href = detail?.path ? mobileHref(detail.path) : null;
        if (!href) return;

        if (following.current) {
          router.push(href as Parameters<typeof router.push>[0]);
          return;
        }

        const who = detail.coachName ?? "Your coach";
        toast.show({
          message: `${who} wants to look at this together`,
          variant: "info",
          action: {
            label: "Follow",
            onPress: () => {
              following.current = true;
              router.push(href as Parameters<typeof router.push>[0]);
            },
          },
        });
      },
    );

    return () => sub.remove();
  }, [enabled, toast]);
}
