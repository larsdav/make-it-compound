import { useEffect } from "react";
import { Dimensions } from "react-native";
import { applyOrientationPolicy } from "../lib/orientation";

/**
 * Mounted once in the root layout: applies the portrait-on-phones /
 * rotate-on-large-screens policy at startup and re-applies it whenever the
 * physical screen changes (a foldable folding/unfolding mid-session moves
 * across the 600dp threshold). No-op on iOS (static portrait via app.json).
 */
export function useAdaptiveOrientation() {
  useEffect(() => {
    void applyOrientationPolicy();
    const sub = Dimensions.addEventListener("change", () => {
      void applyOrientationPolicy();
    });
    return () => sub.remove();
  }, []);
}
