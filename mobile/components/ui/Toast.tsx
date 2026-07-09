import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import Animated, { SlideInDown, SlideOutDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "../../contexts/ThemeContext";
import { noteErrorShown } from "../../lib/store-review";

export type ToastVariant = "success" | "error" | "info";

export interface ToastOptions {
  message: string;
  variant?: ToastVariant;
  /** Optional single action rendered as a tappable label beside the message. */
  action?: { label: string; onPress: () => void };
}

interface ToastContextValue {
  show: (options: ToastOptions) => void;
  /** The toast currently on screen (null when none). Consumed by ToastOutlet. */
  current: ToastOptions | null;
  /** Dismiss the current toast and advance to the next queued one. */
  advance: () => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const AUTO_DISMISS_MS = 3000;
/** Toasts with an action stay up longer so the user has time to tap. */
const AUTO_DISMISS_ACTION_MS = 20_000;

/**
 * The visible toast itself. Rendered once at the app root by ToastProvider AND
 * again inside every native <Modal> (BottomSheet, ActionSheet) via the same
 * shared context.
 *
 * WHY the duplication: a RN <Modal> is a separate native window that paints on
 * top of the app root, so a toast rendered only at the root is HIDDEN behind
 * any open sheet — the user sees nothing happen (the home-value "Get Estimate"
 * bug). Modals preserve React context, so an outlet mounted inside a modal
 * reads the same `current` state and renders the toast WITHIN that window, on
 * top of the sheet. When no modal is open, only the root outlet is visible;
 * when one is, the root copy sits harmlessly behind it. Both share the
 * provider's single state + auto-dismiss timer, so they never diverge.
 */
export function ToastOutlet() {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("ToastOutlet must be used inside <ToastProvider>");
  const { current, advance } = ctx;
  if (!current) return null;

  // Resolved inside render — never snapshot the theme-dynamic tokens into a
  // module-level constant (they would freeze to the light theme).
  const variantBg: Record<ToastVariant, string> = {
    success: colors.primary,
    error: colors.danger,
    info: colors.foreground,
  };

  return (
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
      <Pressable
        accessibilityRole="alert"
        onPress={current.action ? undefined : advance}
        className="flex-row items-center justify-between px-4 py-3"
      >
        <Text
          className="flex-1 font-sans text-sm font-medium"
          // `info` sits on the foreground (inverse) surface, so its label
          // must be the background color to stay legible in both themes;
          // success/danger fills always take white.
          style={{ color: current.variant === "info" ? colors.background : colors.onPrimary }}
        >
          {current.message}
        </Text>
        {current.action ? (
          <View className="ml-3">
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                current.action!.onPress();
                advance();
              }}
              className="rounded-md px-3 py-1 active:opacity-70"
              style={{ backgroundColor: "rgba(255,255,255,0.2)" }}
            >
              <Text
                className="font-sans text-sm font-semibold"
                style={{ color: current.variant === "info" ? colors.background : colors.onPrimary }}
              >
                {current.action.label}
              </Text>
            </Pressable>
          </View>
        ) : null}
      </Pressable>
    </Animated.View>
  );
}

/** Mount once at the root. Children call `useToast().show(...)` from anywhere. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<ToastOptions | null>(null);
  const queue = useRef<ToastOptions[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const advance = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const next = queue.current.shift() ?? null;
    setCurrent(next);
  }, []);

  // Schedule auto-dismiss whenever a toast becomes visible. Action toasts
  // stay up longer so the user has time to tap the action.
  useEffect(() => {
    if (!current) return;
    const delay = current.action ? AUTO_DISMISS_ACTION_MS : AUTO_DISMISS_MS;
    timer.current = setTimeout(advance, delay);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [current, advance]);

  const show = useCallback((options: ToastOptions) => {
    // Error toasts hold back store-review prompts for a beat
    // (lib/store-review.ts ERROR_QUIET_MS).
    if (options.variant === "error") noteErrorShown();
    setCurrent((existing) => {
      if (existing) {
        queue.current.push(options);
        return existing;
      }
      return options;
    });
  }, []);

  return (
    <ToastContext.Provider value={{ show, current, advance }}>
      {children}
      <ToastOutlet />
    </ToastContext.Provider>
  );
}

export function useToast(): Pick<ToastContextValue, "show"> {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}
