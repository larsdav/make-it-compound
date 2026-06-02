/**
 * Notifications screen — reads /api/notifications, lets the user
 * mark-read / dismiss inline. Pull-to-refresh; arrives via realtime.
 */

import {
  Pressable, RefreshControl, ScrollView, StyleSheet, Text, View,
} from "react-native";
import { Stack } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { ErrorView } from "@/components/ErrorView";
import { SkeletonList } from "@/components/Skeleton";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import {
  listNotifications, markNotificationRead, dismissNotification,
} from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import type { Notification } from "@/api/types";
import { formatRelativeTime } from "@/util/format";

export default function NotificationsScreen() {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: qk.notifications,
    queryFn:  () => listNotifications().then((r) => r.notifications),
  });

  const markAllMut = useMutation({
    mutationFn: () => markNotificationRead(),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.notifications });
      qc.invalidateQueries({ queryKey: qk.boot });
    },
  });

  if (query.isError) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Notifications" }} />
        <View style={styles.errorWrap}>
          <ErrorView message={query.error?.message ?? "Couldn't load."} onRetry={() => query.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  const items = query.data ?? [];
  const unread = items.filter((n) => !n.readAt && !n.dismissedAt);

  return (
    <ScreenContainer>
      <Stack.Screen
        options={{
          headerShown: true, title: "Notifications",
          headerRight: unread.length > 0 ? () => (
            <Pressable
              hitSlop={12}
              onPress={() => markAllMut.mutate()}
              testID="notif-mark-all"
              accessibilityLabel="Mark all as read"
            >
              <Text style={[typography.captionStrong, { color: colors.brand.green, paddingRight: 12 }]}>
                Mark all read
              </Text>
            </Pressable>
          ) : undefined,
        }}
      />

      {query.isLoading ? (
        <View style={{ paddingTop: 12 }}><SkeletonList rows={5} /></View>
      ) : items.length === 0 ? (
        <EmptyState
          icon="checkmark-done-outline"
          title="No notifications"
          body="You're caught up — we'll let you know if anything needs your attention."
        />
      ) : (
        <ScrollView
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl refreshing={query.isRefetching} onRefresh={() => query.refetch()} tintColor={colors.brand.green} />
          }
        >
          {items.map((n) => <NotifRow key={n.id} n={n} />)}
        </ScrollView>
      )}
    </ScreenContainer>
  );
}

function NotifRow({ n }: { n: Notification }) {
  const qc = useQueryClient();
  const unread = !n.readAt && !n.dismissedAt;

  const dismissMut = useMutation({
    mutationFn: () => dismissNotification(n.id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.notifications });
      qc.invalidateQueries({ queryKey: qk.boot });
    },
  });

  return (
    <Card style={[styles.row, unread && styles.unread]}>
      <View style={styles.dot}>{unread ? <View style={styles.dotFill} /> : null}</View>
      <View style={{ flex: 1 }}>
        <Text style={[typography.bodyEmphasised, { color: colors.text.primary }]} numberOfLines={2}>
          {n.title}
        </Text>
        {n.body ? (
          <Text style={[typography.body, { color: colors.text.secondary, marginTop: 4 }]} numberOfLines={3}>
            {n.body}
          </Text>
        ) : null}
        <Text style={[typography.caption, { color: colors.text.muted, marginTop: 6 }]}>
          {formatRelativeTime(n.createdAt)}
        </Text>
      </View>
      <Pressable
        hitSlop={12}
        onPress={() => dismissMut.mutate()}
        accessibilityLabel="Dismiss"
        testID={`notif-dismiss-${n.id}`}
      >
        <Ionicons name="close" size={20} color={colors.text.muted} />
      </Pressable>
    </Card>
  );
}

const styles = StyleSheet.create({
  list:   { padding: 16, gap: 10 },
  row:    { padding: 14, flexDirection: "row", alignItems: "flex-start", gap: 12 },
  unread: { backgroundColor: colors.brand.greenLight, borderColor: colors.brand.greenBorder },
  dot:    { width: 10, height: 10, marginTop: 6 },
  dotFill:{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.brand.green },
  errorWrap: { flex: 1, justifyContent: "center" },
});
