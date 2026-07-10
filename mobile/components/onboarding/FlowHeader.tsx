import { Pressable, Text, View } from "react-native";
import { colors } from "../../constants/colors";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

export interface FlowHeaderProps {
  /** 1-based current step. */
  step: number;
  totalSteps: number;
  title: string;
  subtitle?: string;
  /** Back affordance — hidden on the first step. */
  onBack?: () => void;
}

/** Step header shared by the budget-method onboarding flows: back chevron,
 *  progress dots, title + supporting line. */
export function FlowHeader({ step, totalSteps, title, subtitle, onBack }: FlowHeaderProps) {
  return (
    <View className="px-6 pt-4">
      <View className="flex-row items-center justify-between">
        {onBack ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back"
            onPress={onBack}
            className="items-start justify-center active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
          >
            <Text className="font-sans text-2xl text-foreground">‹</Text>
          </Pressable>
        ) : (
          <View style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }} />
        )}
        <View
          className="flex-row items-center gap-1.5"
          accessibilityLabel={`Step ${step} of ${totalSteps}`}
        >
          {Array.from({ length: totalSteps }, (_, i) => (
            <View
              key={i}
              className="rounded-full"
              style={{
                width: i + 1 === step ? 18 : 6,
                height: 6,
                backgroundColor: i + 1 <= step ? colors.primary : colors.border,
              }}
            />
          ))}
        </View>
        <View style={{ minWidth: MIN_TOUCH_TARGET }} />
      </View>
      <Text className="mt-2 font-sans text-2xl font-bold text-foreground">{title}</Text>
      {subtitle ? (
        <Text className="mt-1 font-sans text-sm text-muted-foreground">{subtitle}</Text>
      ) : null}
    </View>
  );
}
