import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import * as Haptics from "expo-haptics";
import { colors } from "../../constants/colors";

export interface CelebrationProps {
  /** Edge-triggered: the burst plays once each time this flips to `true` —
   *  not on every render where it's already `true`. */
  trigger: boolean;
}

const PARTICLE_COUNT = 16;
const DURATION_MS = 900;
const MAX_STAGGER_MS = 140;

/** Precomputed, deterministic burst geometry — evenly spread around a full
 *  circle with slight per-particle jitter (spacing/distance/delay) so it
 *  doesn't read as a too-mechanical set of spokes, without needing
 *  `Math.random()` on every mount. */
const PARTICLES = Array.from({ length: PARTICLE_COUNT }, (_, i) => ({
  angle: (i / PARTICLE_COUNT) * Math.PI * 2 + (i % 2 === 0 ? 0.12 : -0.1),
  distance: 46 + ((i * 37) % 28), // 46–74px from center
  size: 5 + (i % 3) * 2, // 5 / 7 / 9 px
  delay: (i * 47) % MAX_STAGGER_MS,
}));

/** Tasteful, brand-toned burst palette — mint/gold/pine accents plus one
 *  neutral (sage), cycled across particles. Deliberately not a full rainbow —
 *  this is a finance app, not confetti. Resolved via the theme-dynamic
 *  `colors` getters (never the raw `brand` primitives) inside render. */
function particleColor(i: number): string {
  const cycle = [colors.mint, colors.gold, colors.pine, colors.categoryFallback];
  return cycle[i % cycle.length]!;
}

function Particle({
  angle,
  distance,
  size,
  delay,
  color,
  playToken,
}: {
  angle: number;
  distance: number;
  size: number;
  delay: number;
  color: string;
  playToken: number;
}) {
  const progress = useSharedValue(0);

  useEffect(() => {
    if (playToken === 0) return; // 0 = never played yet.
    progress.value = 0;
    progress.value = withDelay(
      delay,
      withTiming(1, { duration: DURATION_MS, easing: Easing.out(Easing.cubic) }),
    );
    return () => cancelAnimation(progress);
    // playToken is the only thing that should re-trigger this animation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playToken]);

  const style = useAnimatedStyle(() => {
    const p = progress.value;
    const dx = Math.cos(angle) * distance * p;
    const dy = Math.sin(angle) * distance * p;
    // Pop in over the first 30%, hold briefly, then shrink slightly while
    // fading out over the back 40% — a soft burst-and-dissolve, not a bounce.
    const scale = p < 0.3 ? p / 0.3 : 1 - (p - 0.3) * 0.4;
    const opacity = p < 0.6 ? 1 : Math.max(0, 1 - (p - 0.6) / 0.4);
    return {
      opacity,
      transform: [{ translateX: dx }, { translateY: dy }, { scale }],
    };
  });

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        style,
        {
          position: "absolute",
          top: "50%",
          left: "50%",
          width: size,
          height: size,
          marginLeft: -size / 2,
          marginTop: -size / 2,
          borderRadius: size / 2,
          backgroundColor: color,
        },
      ]}
    />
  );
}

/**
 * Reusable celebratory particle burst for a positive milestone (goal/debt
 * completion, …): ~16 small brand-toned particles fan out from the center of
 * whatever it's mounted inside and fade over ~900ms, plus a single success
 * haptic. Purely decorative — `pointerEvents="none"` throughout, so it never
 * intercepts touches on the content it overlays.
 *
 * Mount it as a child of a `position: relative` container sized to the area
 * you want the burst centered on (RN Views default to `position: relative`,
 * so a plain `<View>` — e.g. a `Card`'s content wrapper — works with no
 * extra styling). It renders `position: absolute`, filling that parent.
 *
 * `trigger` is edge-triggered: the burst plays once on each false→true flip,
 * not on every render where it's already `true` (so a screen can derive
 * `trigger` from "just transitioned to complete" and mount this
 * unconditionally). It self-cleans — every particle ends at opacity 0, so
 * nothing lingers after the animation finishes and a later re-trigger
 * replays cleanly from scratch.
 */
export function Celebration({ trigger }: CelebrationProps) {
  // 0 = never played; bumped on each rising edge of `trigger` so every
  // Particle's effect (keyed on this token) fires exactly once per flip.
  const [playToken, setPlayToken] = useState(0);
  const wasTriggered = useRef(false);

  useEffect(() => {
    if (trigger && !wasTriggered.current) {
      wasTriggered.current = true;
      setPlayToken((t) => t + 1);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } else if (!trigger) {
      wasTriggered.current = false;
    }
  }, [trigger]);

  if (playToken === 0) return null;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {PARTICLES.map((particle, i) => (
        <Particle key={i} {...particle} color={particleColor(i)} playToken={playToken} />
      ))}
    </View>
  );
}
