import { Pressable, Text, View } from "react-native";
import type { MethodPickerResponse, BudgetMethodWire } from "@compound/shared";
import { Badge } from "../ui";
import { colors } from "../../constants/colors";
import { METHOD_UNAVAILABLE_COPY } from "../../constants/budgetMethods";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

export interface MethodPickerCardsProps {
  methods: MethodPickerResponse["methods"];
  /** Highlighted as "Your coach recommends this" (coach default with client
   *  choice on). */
  coachRecommended: BudgetMethodWire | null;
  onSelect: (method: BudgetMethodWire) => void;
  /** Method currently being submitted — disables the list, dims the rest. */
  pendingMethod: BudgetMethodWire | null;
}

/**
 * The four method cards shared by the new-user picker (/onboarding/method)
 * and the existing-user welcome-back interstitial — same cards, different
 * heading + POST endpoint on the host screens. Locked cards (custom without
 * a qualifying coach) are non-selectable with the stable-slug explanation;
 * selection is ALSO enforced server-side, the disabled state is UX only.
 */
export function MethodPickerCards({
  methods,
  coachRecommended,
  onSelect,
  pendingMethod,
}: MethodPickerCardsProps) {
  return (
    <View className="gap-3">
      {methods.map((m) => {
        const locked = !m.available;
        const isPending = pendingMethod === m.method;
        const recommended = coachRecommended === m.method;
        return (
          <Pressable
            key={m.method}
            accessibilityRole="button"
            accessibilityState={{ disabled: locked || pendingMethod !== null }}
            disabled={locked || pendingMethod !== null}
            onPress={() => onSelect(m.method)}
            className="rounded-2xl border bg-surface p-4 active:opacity-80"
            style={{
              minHeight: MIN_TOUCH_TARGET,
              borderColor: recommended ? colors.primary : colors.border,
              borderWidth: recommended ? 2 : 1,
              opacity: locked ? 0.55 : pendingMethod !== null && !isPending ? 0.6 : 1,
            }}
          >
            <View className="flex-row items-center gap-2">
              <Text className="flex-1 font-sans text-base font-bold text-foreground">
                {m.name}
              </Text>
              {recommended ? <Badge label="Coach recommended" variant="success" /> : null}
              {isPending ? (
                <Text className="font-sans text-xs text-muted-foreground">Saving…</Text>
              ) : null}
            </View>
            <Text className="mt-1 font-sans text-sm text-muted-foreground">{m.description}</Text>
            <Text className="mt-1 font-sans text-xs text-muted-foreground">{m.goodFor}</Text>
            {locked ? (
              <Text className="mt-2 font-sans text-xs font-semibold" style={{ color: colors.warning }}>
                🔒{" "}
                {m.unavailableReason
                  ? METHOD_UNAVAILABLE_COPY[m.unavailableReason]
                  : "Requires a coach with a published framework"}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}
