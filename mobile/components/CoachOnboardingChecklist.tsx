import { Pressable, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { Card } from "@/components/ui/Card";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

/**
 * Post-approval onboarding checklist on the coach dashboard (Gap 10 —
 * mirrors components/coach/CoachOnboardingChecklist.tsx on web). DB-backed
 * (coach_onboarding_progress): steps reflect real completion state and
 * auto-resolve server-side as the coach does the work — no manual
 * checkboxes. Dismissible forever; renders nothing when `should_show` is
 * false (dismissed, completed-and-acknowledged, or approved pre-checklist).
 *
 * The "custom template" step appears only for custom-method coaches. The
 * methodology + template steps are desktop workflows — tapping them opens
 * the coach settings screen, which links out to the web practice tools.
 */
export function CoachOnboardingChecklist({ onInvite }: { onInvite: () => void }) {
  const router = useRouter();

  const progress = useQuery({
    queryKey: queryKeys.coach.onboarding,
    queryFn: api.coach.getOnboardingProgress,
    staleTime: 5 * 60 * 1000,
  });

  const dismiss = useMutation({
    mutationFn: api.coach.dismissOnboarding,
    onSuccess: () => {
      // Hide immediately — the server stops returning should_show=true.
      queryClient.setQueryData(queryKeys.coach.onboarding, (old: unknown) =>
        old && typeof old === "object" ? { ...old, should_show: false } : old,
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.coach.onboarding });
    },
  });

  const p = progress.data;
  // The checklist is an enhancement — loading/error states render nothing
  // rather than holding up the dashboard.
  if (!p || !p.should_show) return null;

  const steps: {
    done: boolean;
    label: string;
    hint?: string;
    onPress?: () => void;
  }[] = [
    {
      done: p.step_methodology_set,
      label: "Confirm your methodology",
      hint: "We pre-set it from your application — review it in settings.",
      onPress: () => router.push("/(coach)/settings"),
    },
    ...(p.custom_step_applicable
      ? [
          {
            done: p.step_custom_template_created,
            label: "Create your custom template",
            hint: "Build your framework's buckets on the web practice tools.",
            onPress: () => router.push("/(coach)/settings"),
          },
        ]
      : []),
    {
      done: p.step_first_client_invited,
      label: "Invite your first client",
      hint: "By email — they set up their budget in about 5 minutes.",
      onPress: onInvite,
    },
    {
      done: p.step_first_session_note,
      label: "Write your first session note",
      hint: "Open any client below and add a note.",
    },
  ];

  const allDone = steps.every((s) => s.done);

  return (
    // Softened (2026-07-10 UI audit): a standard card surface with a left
    // primary-accent border, not a solid colors.primary fill — the dashboard
    // already has a stat-card row plus alert content competing for
    // attention, and a solid green banner was one surface too many.
    <Card
      style={{ marginBottom: 12, borderLeftWidth: 4, borderLeftColor: colors.primary }}
    >
      <View
        accessibilityLabel="Getting-started checklist"
        className="flex-row items-start justify-between gap-3"
      >
        <View className="flex-1">
          <Text
            className="font-sans text-[10px] font-bold uppercase tracking-widest text-primary"
          >
            Welcome to Compound for Coaches
          </Text>
          <Text className="mb-3 mt-1 font-sans text-lg font-bold leading-snug text-foreground">
            {allDone
              ? "You're all set! Your coaching practice is ready."
              : "A few steps to your first session."}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss checklist"
          disabled={dismiss.isPending}
          onPress={() => dismiss.mutate()}
          className="items-end justify-center active:opacity-70"
          style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
        >
          <Text className="font-sans text-xs font-semibold text-muted-foreground underline">
            {dismiss.isPending ? "Dismissing…" : "Dismiss"}
          </Text>
        </Pressable>
      </View>

      {steps.map((step) => (
        <Pressable
          key={step.label}
          accessibilityRole={step.onPress && !step.done ? "button" : undefined}
          accessibilityLabel={`${step.label}${step.done ? " — done" : ""}`}
          disabled={step.done || !step.onPress}
          onPress={step.onPress}
          className="flex-row items-start gap-3 py-2 active:opacity-80"
          style={{ minHeight: MIN_TOUCH_TARGET }}
        >
          <View
            className="mt-0.5 items-center justify-center rounded-full border-2"
            style={{
              width: 20,
              height: 20,
              borderColor: step.done ? colors.goldLight : colors.border,
              backgroundColor: step.done ? colors.goldLight : "transparent",
            }}
          >
            {step.done ? (
              <Text className="font-sans text-[11px] font-bold" style={{ color: colors.evergreen }}>
                ✓
              </Text>
            ) : null}
          </View>
          <View className="flex-1">
            <Text
              className="font-sans text-sm font-medium text-foreground"
              style={{
                opacity: step.done ? 0.7 : 1,
                textDecorationLine: step.done ? "line-through" : step.onPress ? "underline" : "none",
              }}
            >
              {step.label}
            </Text>
            {!step.done && step.hint ? (
              <Text className="mt-0.5 font-sans text-xs text-muted-foreground">{step.hint}</Text>
            ) : null}
          </View>
        </Pressable>
      ))}
    </Card>
  );
}
