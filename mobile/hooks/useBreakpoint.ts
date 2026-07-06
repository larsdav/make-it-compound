import { useWindowDimensions } from "react-native";
import { WIDE_SCREEN_MIN_DP } from "../constants/layout";

/**
 * The one sanctioned way to branch layout on screen size. WINDOW-based (not
 * device/screen-based) so split-screen and foldable fold/unfold resizes
 * re-render with the right answer automatically. Never snapshot dimensions at
 * module scope — call this inside render. (The runtime orientation policy in
 * lib/orientation.ts is the deliberate exception: it keys off the physical
 * screen so a split-screen window can never wrongly lock a tablet to
 * portrait.)
 */
export function useBreakpoint() {
  const { width, height } = useWindowDimensions();
  return { width, height, isWide: width >= WIDE_SCREEN_MIN_DP } as const;
}
