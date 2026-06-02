/**
 * Minimal toast — global imperative API. Mount once at app root via
 * <ToastHost />, fire from anywhere with `toast.success(msg)` etc.
 */

import { useEffect, useRef, useState } from "react";
import { Animated, StyleSheet, Text } from "react-native";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { errorHaptic, successHaptic, warningHaptic } from "@/util/haptics";

type Kind = "success" | "error" | "info";
type Listener = (msg: string, kind: Kind) => void;

const listeners = new Set<Listener>();

// Toasts pair with the matching haptic feedback type so the user feels
// the same signal they see (HIG-recommended pairing).
export const toast = {
  success: (m: string) => { successHaptic(); listeners.forEach((l) => l(m, "success")); },
  error:   (m: string) => { errorHaptic();   listeners.forEach((l) => l(m, "error"));   },
  info:    (m: string) => { warningHaptic(); listeners.forEach((l) => l(m, "info"));    },
};

interface Active {
  msg:  string;
  kind: Kind;
  key:  number;
}

export function ToastHost() {
  const [active, setActive] = useState<Active | null>(null);
  // Lazy init — Animated.Value must only be constructed once per mount.
  const [opacity] = useState(() => new Animated.Value(0));
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const listener: Listener = (msg, kind) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      setActive({ msg, kind, key: Date.now() });
      Animated.timing(opacity, { toValue: 1, duration: 180, useNativeDriver: true }).start();
      timerRef.current = setTimeout(() => {
        Animated.timing(opacity, { toValue: 0, duration: 220, useNativeDriver: true }).start(() => {
          setActive(null);
        });
      }, 2_800);
    };
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, [opacity]);

  if (!active) return null;
  const bg =
    active.kind === "success" ? colors.state.success :
    active.kind === "error"   ? colors.state.error   :
                                 colors.brand.green;

  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.toast, { opacity, backgroundColor: bg }]}
      accessibilityLiveRegion="polite"
    >
      <Text style={styles.text}>{active.msg}</Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  toast: {
    position: "absolute", left: 16, right: 16, bottom: 100,
    paddingHorizontal: 16, paddingVertical: 12,
    borderRadius: 12, alignItems: "center",
    shadowColor: "#000", shadowOpacity: 0.15, shadowOffset: { width: 0, height: 4 }, shadowRadius: 8,
    elevation: 4,
  },
  text: { ...typography.bodyEmphasised, color: colors.text.inverse },
});
