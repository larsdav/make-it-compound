import { useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatDate } from "@compound/shared";
import { api, ApiError } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { useBudgetMethod } from "@/hooks/useBudgetMethod";
import { messageForError } from "@/lib/errors/messages";
import { METHOD_FLOW_ROUTE } from "@/constants/budgetMethods";
import { Screen } from "@/components/layout/Screen";
import { Button, ErrorState, SkeletonRow, useToast } from "@/components/ui";
import { colors } from "@/constants/colors";

/**
 * /onboarding/restore-offer — shown after a method change when the user has
 * previously COMPLETED a setup on the method they're switching (back) to
 * (mobile mirror of /app/onboarding/[method]/restore-offer). Two paths:
 * "Restore my previous setup" (un-archive — skips onboarding) or "Start
 * fresh" (the method's flow). The restorable setup comes from GET
 * /api/budget-method/restorable; no restorable setup → straight to the flow.
 *
 * A custom restore can 409 `stale_buckets` (coach removed buckets the
 * snapshot still uses) — surfaced as a warning, then re-POSTed with force.
 */
export default function RestoreOfferScreen() {
  const router = useRouter();
  const toast = useToast();
  const resolved = useBudgetMethod();
  const [staleWarning, setStaleWarning] = useState<string | null>(null);

  const restorable = useQuery({
    queryKey: queryKeys.budgetMethod.restorable,
    queryFn: api.budgetMethod.restorable,
    staleTime: 0,
  });

  const data = restorable.data;

  // No active in-progress setup, or nothing to restore → this screen doesn't
  // apply; continue to wherever the state says.
  useEffect(() => {
    if (!data || data.restorable) return;
    if (data.method) {
      router.replace(METHOD_FLOW_ROUTE[data.method]);
    } else {
      router.replace("/(app)");
    }
  }, [data, router]);

  const restore = useMutation({
    mutationFn: ({ force }: { force: boolean }) => {
      if (!data?.restorable) throw new Error("nothing to restore");
      return api.budgetMethod.restore(data.restorable.archivedSetupId, force);
    },
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.settings });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
      router.replace("/(app)");
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "stale_buckets") {
        // Coach-removed bucket names ride in `issues` — show them and offer
        // "Restore anyway" (re-POST with force).
        const names = Array.isArray(err.issues) ? err.issues.filter((i): i is string => typeof i === "string") : [];
        setStaleWarning(
          names.length > 0
            ? `Your coach has removed ${names.join(", ")} from their framework since you last used it. Your data is intact, but those buckets won't match the live template.`
            : "Your coach's framework has changed since you last used this setup. Your data is intact, but it may look different.",
        );
        return;
      }
      toast.show({ message: messageForError(err), variant: "error" });
      if (err instanceof ApiError && (err.code === "not_found" || err.code === "not_restorable")) {
        if (data?.method) router.replace(METHOD_FLOW_ROUTE[data.method]);
      }
    },
  });

  if (restorable.isError) {
    return (
      <Screen>
        <ErrorState onRetry={() => void restorable.refetch()} />
      </Screen>
    );
  }
  if (restorable.isLoading || !data?.restorable) {
    return (
      <Screen>
        <View className="px-6 pt-10">{[0, 1, 2].map((i) => <SkeletonRow key={i} />)}</View>
      </Screen>
    );
  }

  const r = data.restorable;
  const methodName = resolved.methodName ?? "this method";

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 32, paddingBottom: 24 }}>
        <Text className="font-sans text-3xl font-bold text-foreground">
          Welcome back to {methodName}
        </Text>
        <Text className="mt-2 font-sans text-base text-muted-foreground">
          You&apos;ve used this before. Your previous setup was archived when you switched methods —
          we can bring it back exactly as you left it, or you can start fresh.
        </Text>

        <View className="mt-6 rounded-2xl border bg-surface p-4" style={{ borderColor: colors.border }}>
          <Text className="font-sans text-xs font-bold uppercase tracking-widest text-muted-foreground">
            Your previous setup
          </Text>
          <Text className="mt-2 font-sans text-sm font-bold text-foreground">{r.summaryLine}</Text>
          <Text className="mt-1 font-sans text-xs text-muted-foreground">
            Last used {formatDate(r.archivedAt)}
          </Text>
        </View>

        {r.templateWarning && !staleWarning ? (
          <View className="mt-3 rounded-2xl p-4" style={{ backgroundColor: colors.warningSurface }}>
            <Text className="font-sans text-sm text-foreground">
              Your previous setup used a custom template from your coach that may have changed.
              Your buckets and data are intact, but the template may look different.
            </Text>
          </View>
        ) : null}

        {staleWarning ? (
          <View className="mt-3 rounded-2xl p-4" style={{ backgroundColor: colors.warningSurface }}>
            <Text className="font-sans text-sm text-foreground">{staleWarning}</Text>
          </View>
        ) : null}
      </ScrollView>
      <View className="gap-3 px-6 pb-6">
        <Button
          size="lg"
          loading={restore.isPending}
          onPress={() => restore.mutate({ force: staleWarning !== null })}
        >
          {staleWarning ? "Restore anyway" : "Restore my previous setup"}
        </Button>
        <Button
          variant="secondary"
          disabled={restore.isPending}
          onPress={() => {
            if (data.method) router.replace(METHOD_FLOW_ROUTE[data.method]);
          }}
        >
          Start fresh
        </Button>
      </View>
    </Screen>
  );
}
