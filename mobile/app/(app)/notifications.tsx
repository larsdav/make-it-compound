import { Pressable, RefreshControl, Text, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import ReanimatedSwipeable from "react-native-gesture-handler/ReanimatedSwipeable";
import { useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { AppNotification, NotificationsResponse } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { performPushTap } from "@/lib/push";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { EmptyState, ErrorState } from "@/components/ui";
import { CardListSkeleton } from "@/components/skeletons";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export default function NotificationsScreen() {
  const router = useRouter();

  const notifications = useQuery({
    queryKey: queryKeys.notifications.list,
    queryFn: api.notifications.list,
    staleTime: 60 * 1000,
  });

  const markRead = useMutation({
    mutationFn: (id: string) => api.notifications.markRead(id),
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.notifications.list });
      const previous = queryClient.getQueryData<NotificationsResponse>(
        queryKeys.notifications.list,
      );
      queryClient.setQueryData<NotificationsResponse>(queryKeys.notifications.list, (old) =>
        old
          ? {
              unreadCount: Math.max(0, old.unreadCount - 1),
              notifications: old.notifications.map((n) =>
                n.id === id && !n.readAt ? { ...n, readAt: new Date().toISOString() } : n,
              ),
            }
          : old,
      );
      return { previous };
    },
    onError: (_err, _id, ctx) => {
      if (ctx?.previous) {
        queryClient.setQueryData(queryKeys.notifications.list, ctx.previous);
      }
    },
    // Boot carries the unread badge count — keep it in sync.
    onSettled: () => void queryClient.invalidateQueries({ queryKey: queryKeys.boot }),
  });

  const dismiss = useMutation({
    mutationFn: (id: string) => api.notifications.dismiss(id),
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.notifications.list });
      const previous = queryClient.getQueryData<NotificationsResponse>(
        queryKeys.notifications.list,
      );
      queryClient.setQueryData<NotificationsResponse>(queryKeys.notifications.list, (old) =>
        old
          ? {
              unreadCount: old.notifications.find((n) => n.id === id && !n.readAt)
                ? Math.max(0, old.unreadCount - 1)
                : old.unreadCount,
              notifications: old.notifications.filter((n) => n.id !== id),
            }
          : old,
      );
      return { previous };
    },
    onError: (_err, _id, ctx) => {
      if (ctx?.previous) {
        queryClient.setQueryData(queryKeys.notifications.list, ctx.previous);
      }
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: queryKeys.boot }),
  });

  const open = (n: AppNotification) => {
    if (!n.readAt) markRead.mutate(n.id);
    // navigate (not push) so a bare-group target like "/(app)" (e.g. the daily
    // safe-to-spend notification) switches to the dashboard tab instead of
    // pushing an unselected Tabs navigator (blank screen) — same fix as the
    // push-tap handler in app/_layout.tsx.
    performPushTap({ url: n.actionUrl ?? undefined, type: n.type }, (href) =>
      router.navigate(href as Parameters<typeof router.navigate>[0]),
    );
  };

  if (notifications.isLoading) {
    return (
      <Screen>
        <Header title="Notifications" />
        <CardListSkeleton label="Loading notifications" rows={6} />
      </Screen>
    );
  }
  if (notifications.isError) {
    return (
      <Screen>
        <Header title="Notifications" />
        <ErrorState onRetry={() => void notifications.refetch()} />
      </Screen>
    );
  }

  const rows = (notifications.data?.notifications ?? []).filter((n) => !n.dismissedAt);

  return (
    <Screen>
      <Header title="Notifications" />
      <FlashList
        data={rows}
        keyExtractor={(n) => n.id}
        contentContainerStyle={{ paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={notifications.isRefetching}
            onRefresh={() => void notifications.refetch()}
            tintColor={colors.primary}
          />
        }
        ListEmptyComponent={
          <EmptyState
            icon="🔔"
            title="All Caught Up"
            body="Budget alerts, bank-connection issues, and coach messages land here."
          />
        }
        renderItem={({ item }) => (
          <ReanimatedSwipeable
            friction={2}
            rightThreshold={60}
            overshootRight={false}
            renderRightActions={() => (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Dismiss notification"
                onPress={() => dismiss.mutate(item.id)}
                className="items-center justify-center px-6"
                style={{ backgroundColor: colors.danger }}
              >
                <Text className="font-sans text-sm font-semibold text-white">Dismiss</Text>
              </Pressable>
            )}
          >
            <Pressable
              accessibilityRole="button"
              onPress={() => open(item)}
              className="flex-row items-start gap-3 border-b border-border px-4 py-3 active:opacity-70"
              style={{
                minHeight: MIN_TOUCH_TARGET,
                backgroundColor: item.readAt ? colors.background : colors.muted,
              }}
            >
              <View
                className="mt-2 rounded-full"
                style={{
                  width: 8,
                  height: 8,
                  backgroundColor: item.readAt ? "transparent" : colors.primary,
                }}
              />
              <View className="flex-1">
                <Text
                  className={`font-sans text-sm text-foreground ${item.readAt ? "" : "font-semibold"}`}
                >
                  {item.title}
                </Text>
                {item.body ? (
                  <Text className="mt-0.5 font-sans text-xs text-muted-foreground" numberOfLines={2}>
                    {item.body}
                  </Text>
                ) : null}
                <Text className="mt-1 font-sans text-[11px] text-muted-foreground">
                  {timeAgo(item.createdAt)}
                </Text>
              </View>
            </Pressable>
          </ReanimatedSwipeable>
        )}
      />
    </Screen>
  );
}
