import { Pressable, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { api } from "../lib/api";
import { queryKeys } from "../constants/queryKeys";
import { queryClient } from "../lib/queryClient";
import { Card } from "./ui";
import { colors } from "../constants/colors";
import { MIN_TOUCH_TARGET } from "../constants/spacing";

/** Web route → mobile route for the checklist's item links. A tiny local
 *  map in the style of routeForPushData (lib/push.ts), kept separate since
 *  that file is push-notification specific. Extend as new items are added. */
function mobileRouteForHref(href: string): string {
  if (href.startsWith("/app/accounts")) return "/(app)/accounts";
  if (href.startsWith("/app/budget")) return "/(app)/budget";
  if (href.startsWith("/app/goals")) return "/(app)/goals";
  if (href.startsWith("/app/transactions")) return "/(app)/transactions";
  if (href.startsWith("/app/subscriptions")) return "/(app)/subscriptions";
  return "/(app)";
}

/**
 * Post-onboarding setup checklist — dismissible dashboard card mirroring the
 * web dashboard's GettingStartedChecklist (DashboardBelowFold.tsx). Items
 * and their done-conditions are computed server-side. Hides itself once
 * dismissed, once every listed item is done, or once the server says the
 * three essentials (bank + budget + goal) are done even if the optional
 * items remain — matching the web behavior.
 */
export function GettingStartedChecklist() {
  const router = useRouter();

  const checklist = useQuery({
    queryKey: queryKeys.gettingStarted,
    queryFn: api.gettingStarted.get,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  const dismiss = async () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    // Optimistic — a failed dismiss just means the card may reappear next
    // launch, which is harmless (mirrors WeeklyPulse's dismiss pattern).
    queryClient.setQueryData(queryKeys.gettingStarted, (old: unknown) =>
      old ? { ...(old as object), dismissed: true } : old,
    );
    try {
      await api.gettingStarted.dismiss();
    } catch {
      // Best-effort — the optimistic hide already stands.
    }
  };

  const data = checklist.data;
  if (!data) return null;
  if (data.dismissed || data.essentialsDone) return null;

  const items = data.items ?? [];
  if (items.length > 0 && items.every((i) => i.done)) return null;

  const doneCount = items.filter((i) => i.done).length;
  const percent = items.length > 0 ? (doneCount / items.length) * 100 : 0;

  return (
    <View className="px-4 pt-2">
      <Card>
        <View className="flex-row items-start justify-between">
          <Text className="flex-1 pr-2 font-sans text-base font-semibold text-foreground">
            Get set up
          </Text>
          <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
            {doneCount} of {items.length}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Dismiss setup checklist"
            onPress={() => void dismiss()}
            className="items-center justify-center active:opacity-70"
            style={{
              minHeight: MIN_TOUCH_TARGET,
              minWidth: 32,
              marginTop: -8,
              marginRight: -8,
              marginLeft: 4,
            }}
          >
            <Text className="font-sans text-lg text-muted-foreground">✕</Text>
          </Pressable>
        </View>

        <View className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <View
            style={{
              width: `${percent}%`,
              height: "100%",
              borderRadius: 9999,
              backgroundColor: colors.primary,
            }}
          />
        </View>

        <View className="mt-3" style={{ gap: 2 }}>
          {items.map((item, idx) => (
            <Pressable
              key={item.key}
              accessibilityRole="button"
              accessibilityLabel={`${item.label}${item.done ? ", done" : ""}`}
              disabled={item.done}
              onPress={() =>
                router.push(mobileRouteForHref(item.href) as Parameters<typeof router.push>[0])
              }
              className={`flex-row items-center gap-2.5 ${item.done ? "" : "active:opacity-70"} ${idx > 0 ? "mt-1" : ""}`}
              style={{ minHeight: MIN_TOUCH_TARGET }}
            >
              <Text className="text-base">{item.done ? "☑" : "☐"}</Text>
              <View className="flex-1">
                <Text
                  className="font-sans text-sm text-foreground"
                  style={
                    item.done
                      ? { color: colors.mutedForeground, textDecorationLine: "line-through" }
                      : undefined
                  }
                >
                  {item.label}
                </Text>
                {!item.done && item.hint ? (
                  <Text className="font-sans text-xs text-muted-foreground" numberOfLines={1}>
                    {item.hint}
                  </Text>
                ) : null}
              </View>
              {!item.done ? (
                <Text className="font-sans text-base text-muted-foreground">›</Text>
              ) : null}
            </Pressable>
          ))}
        </View>
      </Card>
    </View>
  );
}
