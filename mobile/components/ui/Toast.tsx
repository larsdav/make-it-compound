import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, Text } from "react-native";
import Animated, { SlideInDown, SlideOutDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "../../contexts/ThemeContext";

export type ToastVariant = "success" | "error" | "info";

export interface ToastOptions {
  message: string;
  variant?: ToastVariant;
}

interface ToastContextValue {
  show: (options: ToastOptions) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const AUTO_DISMISS_MS = 3000;

/** Mount once at the root. Children call `useToast().show(...)` from anywhere. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  // Resolved inside render — never snapshot the theme-dynamic tokens into a
  // module-level constant (they would freeze to the light theme).
  const variantBg: Record<ToastVariant, string> = {
    success: colors.primary,
    error: colors.danger,
    info: colors.foreground,
  };
  const [current, setCurrent] = useState<ToastOptions | null>(null);
  const queue = useRef<ToastOptions[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const advance = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const next = queue.current.shift() ?? null;
    setCurrent(next);
  }, []);

  // Schedule auto-dismiss whenever a toast becomes visible.
  useEffect(() => {
    if (!current) return;
    timer.current = setTimeout(advance, AUTO_DISMISS_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [current, advance]);

  const show = useCallback((options: ToastOptions) => {
    setCurrent((existing) => {
      if (existing) {
        queue.current.push(options);
        return existing;
      }
      return options;
    });
  }, []);

  return (
    <ToastContext.Provider value={{ show }}>
      {children}
      {current ? (
        <Animated.View
          entering={SlideInDown.duration(250)}
          exiting={SlideOutDown.duration(200)}
          style={{
            position: "absolute",
            left: 16,
            right: 16,
            bottom: insets.bottom + 16,
            borderRadius: 14,
            backgroundColor: variantBg[current.variant ?? "info"],
          }}
        >
          <Pressable accessibilityRole="alert" onPress={advance} className="px-4 py-3">
            <Text
              className="font-sans text-sm font-medium"
              // `info` sits on the foreground (inverse) surface, so its label
              // must be the background color to stay legible in both themes;
              // success/danger fills always take white.
              style={{ color: current.variant === "info" ? colors.background : "#FFFFFF" }}
            >
              {current.message}
            </Text>
          </Pressable>
        </Animated.View>
      ) : null}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}
