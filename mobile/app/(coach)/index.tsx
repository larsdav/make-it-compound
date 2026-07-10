import { useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatDate, type CoachClient } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { TabHeader } from "@/components/layout";
import {
  BottomSheet,
  Button,
  Card,
  ClientCard,
  EmptyState,
  ErrorState,
  FAB,
  Input,
  useToast,
} from "@/components/ui";
import { CoachDashboardSkeleton } from "@/components/skeletons";
import { CoachOnboardingChecklist } from "@/components/CoachOnboardingChecklist";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

const NEEDS_ATTENTION_CAP = 5;

function hasAlert(c: CoachClient): boolean {
  return (
    c.budgetHealth === "needs_attention" ||
    c.budgetHealth === "over_budget" ||
    c.plaidStatus === "needs_reauth"
  );
}

/**
 * Coach dashboard — session-prep-first: stats, the getting-started
 * checklist, and a capped "Needs attention" list (alert-sorted). The full
 * searchable roster lives on the Clients tab (clients/index.tsx) — the
 * dashboard used to duplicate that list, so this screen no longer renders
 * search or the full client roster (2026-07-10 UI audit).
 */
export default function CoachDashboardScreen() {
  const router = useRouter();
  const toast = useToast();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");

  const clients = useQuery({
    queryKey: queryKeys.coach.clients.all,
    queryFn: api.coach.getClients,
    staleTime: 5 * 60 * 1000,
  });

  // Pending/recent invitations — loaded when the invite sheet opens, so a
  // coach can resend one whose email got lost (web parity, invite page).
  const invites = useQuery({
    queryKey: queryKeys.coach.invites,
    queryFn: api.coach.listInvites,
    enabled: inviteOpen,
    staleTime: 60 * 1000,
  });
  const pendingInvites = useMemo(
    () => (invites.data?.invitations ?? []).filter((i) => i.status === "pending"),
    [invites.data],
  );

  const invite = useMutation({
    mutationFn: (email: string) => api.coach.inviteClient(email),
    onSuccess: (_data, email) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setInviteEmail("");
      toast.show({ message: `Invitation sent to ${email}`, variant: "success" });
      void queryClient.invalidateQueries({ queryKey: queryKeys.coach.clients.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.coach.invites });
      // First invite completes a checklist step server-side.
      void queryClient.invalidateQueries({ queryKey: queryKeys.coach.onboarding });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const [resendingId, setResendingId] = useState<string | null>(null);
  const resend = useMutation({
    mutationFn: (invitationId: string) => api.coach.resendInvite(invitationId),
    onMutate: (invitationId) => setResendingId(invitationId),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({ message: "Invitation re-sent.", variant: "success" });
      void queryClient.invalidateQueries({ queryKey: queryKeys.coach.invites });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
    onSettled: () => setResendingId(null),
  });

  const all = useMemo(() => clients.data?.clients ?? [], [clients.data]);
  const alertCount = useMemo(() => all.filter(hasAlert).length, [all]);
  // Alert clients, most-recently-active first, capped so the dashboard stays
  // a quick glance rather than a second full roster.
  const needsAttention = useMemo(
    () =>
      all
        .filter(hasAlert)
        .sort((a, b) => (b.lastActiveAt ?? "").localeCompare(a.lastActiveAt ?? ""))
        .slice(0, NEEDS_ATTENTION_CAP),
    [all],
  );

  return (
    <Screen>
      <TabHeader
        title="Dashboard"
        right={
          <View className="flex-row items-center">
            <View
              accessibilityLabel={
                alertCount > 0 ? `${alertCount} client alerts` : "No client alerts"
              }
              className="items-center justify-center"
              style={{ minWidth: MIN_TOUCH_TARGET, minHeight: MIN_TOUCH_TARGET }}
            >
              <Text className="text-xl">🔔</Text>
              {alertCount > 0 ? (
                <View
                  className="absolute right-1 top-1 items-center justify-center rounded-full"
                  style={{ minWidth: 18, height: 18, backgroundColor: colors.warning }}
                >
                  <Text className="px-1 font-sans text-[10px] font-bold text-white">
                    {alertCount}
                  </Text>
                </View>
              ) : null}
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Coach settings"
              onPress={() => router.push("/(coach)/settings")}
              className="items-center justify-center active:opacity-70"
              style={{ minWidth: MIN_TOUCH_TARGET, minHeight: MIN_TOUCH_TARGET }}
            >
              <Text className="text-2xl">⚙️</Text>
            </Pressable>
          </View>
        }
      />

      {clients.isLoading ? (
        <CoachDashboardSkeleton />
      ) : clients.isError ? (
        <ErrorState error={clients.error} onRetry={() => void clients.refetch()} />
      ) : (
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 96 }}
          refreshControl={
            <RefreshControl
              refreshing={clients.isRefetching}
              onRefresh={() => void clients.refetch()}
              tintColor={colors.primary}
            />
          }
        >
          {/* Post-approval first-run checklist (renders nothing once
              dismissed/completed — should_show comes from the server) */}
          <CoachOnboardingChecklist onInvite={() => setInviteOpen(true)} />

          {/* Summary stats */}
          <View className="mb-4 flex-row gap-3">
            <Card style={{ flex: 1 }}>
              <Text className="font-sans text-xs text-muted-foreground">Clients</Text>
              <Text className="mt-1 font-sans text-xl font-bold text-foreground">
                {all.length}
              </Text>
            </Card>
            <Card style={{ flex: 1 }}>
              <Text className="font-sans text-xs text-muted-foreground">Need attention</Text>
              <Text
                className="mt-1 font-sans text-xl font-bold"
                style={{ color: alertCount > 0 ? colors.warning : colors.foreground }}
              >
                {alertCount}
              </Text>
            </Card>
            <Card style={{ flex: 1 }}>
              <Text className="font-sans text-xs text-muted-foreground">Sessions / wk</Text>
              <Text className="mt-1 font-sans text-xl font-bold text-foreground">
                {clients.data?.sessionsThisWeek ?? 0}
              </Text>
            </Card>
          </View>

          {all.length === 0 ? (
            <EmptyState
              icon="👥"
              title="No clients yet"
              body="Invite your first client and their budget shows up here the moment they connect."
              action={{ label: "Invite a Client", onPress: () => setInviteOpen(true) }}
            />
          ) : (
            <>
              <Text className="mb-2 font-sans text-base font-semibold text-foreground">
                Needs attention
              </Text>
              {needsAttention.length === 0 ? (
                <Card style={{ marginBottom: 12 }}>
                  <Text className="font-sans text-sm text-muted-foreground">
                    Nothing needs attention right now — every client is on track.
                  </Text>
                </Card>
              ) : (
                needsAttention.map((c) => (
                  <ClientCard
                    key={c.clientId}
                    client={c}
                    onPress={() => router.push(`/(coach)/clients/${c.clientId}`)}
                  />
                ))
              )}

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="View all clients"
                onPress={() => router.push("/(coach)/clients")}
                className="mb-3 mt-1 items-start justify-center active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET }}
              >
                <Text className="font-sans text-sm font-semibold text-primary">
                  View all clients →
                </Text>
              </Pressable>
            </>
          )}
        </ScrollView>
      )}

      {/* Invite FAB */}
      <FAB icon="+" onPress={() => setInviteOpen(true)} accessibilityLabel="Invite client" />

      {/* Invite sheet */}
      <BottomSheet isOpen={inviteOpen} onClose={() => setInviteOpen(false)} snapPoints={[0.4, 0.7]}>
        <View className="px-4">
          <Text className="mb-2 font-sans text-lg font-semibold text-foreground">
            Invite a client
          </Text>
          <Text className="mb-3 font-sans text-sm text-muted-foreground">
            They&apos;ll get an email with a link that connects them to your practice.
          </Text>
          <Input
            value={inviteEmail}
            onChangeText={setInviteEmail}
            placeholder="client@example.com"
            inputMode="email"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
          />
          <View className="mt-4">
            <Button
              onPress={() => invite.mutate(inviteEmail.trim().toLowerCase())}
              loading={invite.isPending}
              disabled={!/^\S+@\S+\.\S+$/.test(inviteEmail.trim())}
            >
              Send invitation
            </Button>
          </View>

          {/* Pending invitations — resend the email if it got lost. */}
          {pendingInvites.length > 0 ? (
            <View className="mt-6 pb-6">
              <Text className="mb-2 font-sans text-xs font-semibold uppercase text-muted-foreground">
                Pending invitations
              </Text>
              {pendingInvites.map((inv) => (
                <View
                  key={inv.id}
                  className="flex-row items-center justify-between border-b border-border py-2"
                  style={{ minHeight: MIN_TOUCH_TARGET }}
                >
                  <View className="flex-1 pr-3">
                    <Text className="font-sans text-sm text-foreground" numberOfLines={1}>
                      {inv.email}
                    </Text>
                    <Text className="font-sans text-xs text-muted-foreground">
                      Expires {formatDate(inv.expiresAt)}
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Resend invitation to ${inv.email}`}
                    disabled={resend.isPending}
                    onPress={() => resend.mutate(inv.id)}
                    className="items-center justify-center rounded-full border border-border px-4 active:opacity-70"
                    style={{ minHeight: MIN_TOUCH_TARGET - 8 }}
                  >
                    <Text className="font-sans text-sm font-semibold text-primary">
                      {resendingId === inv.id && resend.isPending ? "Sending…" : "Resend"}
                    </Text>
                  </Pressable>
                </View>
              ))}
            </View>
          ) : (
            <View className="pb-6" />
          )}
        </View>
      </BottomSheet>
    </Screen>
  );
}
