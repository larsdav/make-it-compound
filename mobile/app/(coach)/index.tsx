import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, RefreshControl, Text, View } from "react-native";
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import { useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatDate, type CoachClient } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import {
  BottomSheet,
  Button,
  Card,
  ClientCard,
  EmptyState,
  ErrorState,
  Input,
  useToast,
} from "@/components/ui";
import { CoachDashboardSkeleton } from "@/components/skeletons";
import { CoachOnboardingChecklist } from "@/components/CoachOnboardingChecklist";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

function hasAlert(c: CoachClient): boolean {
  return (
    c.budgetHealth === "needs_attention" ||
    c.budgetHealth === "over_budget" ||
    c.plaidStatus === "needs_reauth"
  );
}

export default function CoachDashboardScreen() {
  const router = useRouter();
  const toast = useToast();
  const [searchText, setSearchText] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const listRef = useRef<FlashListRef<CoachClient>>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchText.trim().toLowerCase()), 200);
    return () => clearTimeout(t);
  }, [searchText]);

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
  // Alerts first, then by last-activity descending.
  const sorted = useMemo(
    () =>
      [...all].sort((a, b) => {
        const alertDelta = Number(hasAlert(b)) - Number(hasAlert(a));
        if (alertDelta !== 0) return alertDelta;
        return (b.lastActiveAt ?? "").localeCompare(a.lastActiveAt ?? "");
      }),
    [all],
  );
  const visible = useMemo(
    () =>
      debouncedSearch
        ? sorted.filter((c) => (c.fullName ?? "").toLowerCase().includes(debouncedSearch))
        : sorted,
    [sorted, debouncedSearch],
  );

  const alertCount = all.filter(hasAlert).length;

  return (
    <Screen>
      {/* Header */}
      <View className="flex-row items-center justify-between px-4 py-2">
        <Text className="flex-1 font-sans text-xl font-bold text-foreground">My Clients</Text>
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
      </View>

      {clients.isLoading ? (
        <CoachDashboardSkeleton />
      ) : clients.isError ? (
        <ErrorState error={clients.error} onRetry={() => void clients.refetch()} />
      ) : (
        <FlashList
          ref={listRef}
          data={visible}
          keyExtractor={(c) => c.clientId}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 96 }}
          refreshControl={
            <RefreshControl
              refreshing={clients.isRefetching}
              onRefresh={() => void clients.refetch()}
              tintColor={colors.primary}
            />
          }
          ListHeaderComponent={
            <View>
              {/* Post-approval first-run checklist (renders nothing once
                  dismissed/completed — should_show comes from the server) */}
              <CoachOnboardingChecklist onInvite={() => setInviteOpen(true)} />

              {/* Summary stats */}
              <View className="mb-3 flex-row gap-3">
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

              {/* Alert banner — alert clients sort first, so jump to the top */}
              {alertCount > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${alertCount} clients need attention — jump to them`}
                  onPress={() => listRef.current?.scrollToOffset({ offset: 0, animated: true })}
                  className="mb-3 rounded-2xl px-4 py-3 active:opacity-80"
                  style={{ backgroundColor: colors.warningSurface, minHeight: MIN_TOUCH_TARGET }}
                >
                  <Text
                    className="font-sans text-sm font-medium"
                    style={{ color: colors.warning }}
                  >
                    ⚠️ {alertCount} client{alertCount === 1 ? "" : "s"} need
                    {alertCount === 1 ? "s" : ""} attention
                  </Text>
                </Pressable>
              ) : null}

              {/* Search */}
              <View className="mb-3">
                <Input
                  value={searchText}
                  onChangeText={setSearchText}
                  placeholder="🔍  Search clients"
                  inputMode="search"
                  autoCorrect={false}
                  returnKeyType="search"
                />
              </View>
            </View>
          }
          ListEmptyComponent={
            debouncedSearch ? (
              <EmptyState
                icon="🔍"
                title={`No clients match "${searchText.trim()}"`}
                body="Try a different name."
                action={{ label: "Clear Search", onPress: () => setSearchText("") }}
              />
            ) : (
              <EmptyState
                icon="👥"
                title="No clients yet"
                body="Invite your first client and their budget shows up here the moment they connect."
                action={{ label: "Invite a Client", onPress: () => setInviteOpen(true) }}
              />
            )
          }
          renderItem={({ item }) => (
            <ClientCard
              client={item}
              onPress={() => router.push(`/(coach)/clients/${item.clientId}`)}
            />
          )}
        />
      )}

      {/* Invite FAB */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Invite client"
        onPress={() => setInviteOpen(true)}
        className="absolute bottom-5 right-5 items-center justify-center rounded-full active:opacity-90"
        style={{
          width: 56,
          height: 56,
          backgroundColor: colors.primary,
          shadowColor: colors.shadow,
          shadowOffset: { width: 0, height: 2 },
          shadowOpacity: 0.2,
          shadowRadius: 6,
          elevation: 5,
        }}
      >
        <Text className="font-sans text-2xl text-white">+</Text>
      </Pressable>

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
