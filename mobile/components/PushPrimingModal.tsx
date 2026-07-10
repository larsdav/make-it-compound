import { Modal, Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors } from "../constants/colors";
import { SHEET_MAX_WIDTH } from "../constants/layout";
import { MIN_TOUCH_TARGET } from "../constants/spacing";
import { Button, ToastOutlet } from "./ui";

export interface PushPrimingModalProps {
  isOpen: boolean;
  /** "Turn on notifications" tapped — the caller records the ask and fires
   *  the real `registerForPushNotifications()` OS prompt. */
  onEnable: () => void;
  /** "Not now" tapped, or the sheet dismissed via backdrop/back button —
   *  the caller records the decline (starts the 14-day cooldown). */
  onDismiss: () => void;
}

const BENEFITS = [
  "Your safe-to-spend number, every morning",
  "A heads-up before a budget goes over",
  "A little celebration for goal and debt milestones",
];

/**
 * A soft, in-app "priming" ask shown BEFORE the OS push-permission dialog —
 * gives the user context (why we're asking) instead of a cold system prompt
 * on first launch, which otherwise risks burning the one good first
 * impression for good (iOS treats a decline as close to permanent). Gating
 * (when to show, cooldowns, ask cap) lives entirely in lib/push-priming.ts;
 * this component is presentation-only, mounted once from (app)/_layout.tsx.
 *
 * Bottom-sheet-style slide-up card over a Modal, mirroring ActionSheet's
 * shape (content-hugging, not full-height like BottomSheet) — width-capped
 * and centered on wide screens, safe-area aware. Renders `<ToastOutlet />`
 * inside the Modal per the toasts-over-modals convention (mobile/CLAUDE.md).
 */
export function PushPrimingModal({ isOpen, onEnable, onDismiss }: PushPrimingModalProps) {
  const insets = useSafeAreaInsets();

  return (
    <Modal visible={isOpen} transparent animationType="slide" onRequestClose={onDismiss}>
      <Pressable
        className="flex-1 justify-end"
        style={{ backgroundColor: colors.backdrop }}
        onPress={onDismiss}
        accessibilityLabel="Close"
      >
        <Pressable
          className="w-full self-center overflow-hidden rounded-2xl bg-surface px-6 pt-6"
          style={{ maxWidth: SHEET_MAX_WIDTH, paddingBottom: insets.bottom + 20 }}
          onPress={(e) => e.stopPropagation()}
        >
          <View className="items-center">
            <Text className="text-5xl">🔔</Text>
            <Text className="mt-3 text-center font-sans text-xl font-bold text-foreground">
              Know where your money stands
            </Text>
          </View>

          <View className="mt-5 gap-3">
            {BENEFITS.map((line) => (
              <View key={line} className="flex-row items-start gap-2">
                <Text className="font-sans text-base font-semibold" style={{ color: colors.primary }}>
                  ✓
                </Text>
                <Text className="flex-1 font-sans text-sm text-muted-foreground">{line}</Text>
              </View>
            ))}
          </View>

          <View className="mt-6 gap-2">
            <Button onPress={onEnable}>Turn on notifications</Button>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Not now"
              onPress={onDismiss}
              className="items-center justify-center active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET }}
            >
              <Text className="font-sans text-sm font-medium text-muted-foreground">Not now</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
      {/* Toasts shown while this sheet is open render here, inside the modal
          window, so they're visible on top of it (not hidden at the app root). */}
      <ToastOutlet />
    </Modal>
  );
}
