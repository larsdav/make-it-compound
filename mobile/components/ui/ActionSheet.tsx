import { Modal, Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SHEET_MAX_WIDTH } from "../../constants/layout";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";
import { ToastOutlet } from "./Toast";

export interface ActionSheetAction {
  label: string;
  onPress: () => void;
  variant?: "default" | "danger";
}

export interface ActionSheetProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  actions: ActionSheetAction[];
}

/** iOS-style action sheet; always renders a Cancel row. */
export function ActionSheet({ isOpen, onClose, title, actions }: ActionSheetProps) {
  const insets = useSafeAreaInsets();

  return (
    <Modal visible={isOpen} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable className="flex-1 justify-end bg-black/50" onPress={onClose}>
        <Pressable
          className="w-full gap-2 self-center px-3"
          style={{ maxWidth: SHEET_MAX_WIDTH, paddingBottom: insets.bottom + 12 }}
          onPress={(e) => e.stopPropagation()}
        >
          <View className="overflow-hidden rounded-2xl bg-surface">
            {title ? (
              <View className="items-center border-b border-border px-4 py-3">
                <Text className="font-sans text-sm text-muted-foreground">{title}</Text>
              </View>
            ) : null}
            {actions.map((action, index) => (
              <Pressable
                key={action.label}
                accessibilityRole="button"
                className={`items-center justify-center px-4 active:bg-muted ${index > 0 || title ? "border-t border-border" : ""}`}
                style={{ minHeight: MIN_TOUCH_TARGET + 6 }}
                onPress={() => {
                  onClose();
                  action.onPress();
                }}
              >
                <Text
                  className={`font-sans text-base ${action.variant === "danger" ? "text-danger" : "text-primary"}`}
                >
                  {action.label}
                </Text>
              </Pressable>
            ))}
          </View>
          <View className="overflow-hidden rounded-2xl bg-surface">
            <Pressable
              accessibilityRole="button"
              className="items-center justify-center px-4 active:bg-muted"
              style={{ minHeight: MIN_TOUCH_TARGET + 6 }}
              onPress={onClose}
            >
              <Text className="font-sans text-base font-semibold text-foreground">Cancel</Text>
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
