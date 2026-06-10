import { useCallback, useEffect, useState } from "react";
import { RefreshControl, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as WebBrowser from "expo-web-browser";
import * as Haptics from "expo-haptics";
import { formatDate, type CoachDirectoryEntry } from "@compound/shared";
import { api, ApiError } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { trackEvent } from "@/lib/analytics";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import {
  ActionSheet,
  Badge,
  BottomSheet,
  Button,
  Card,
  CoachAvatar,
  CoachCard,
  ErrorState,
  Input,
  Skeleton,
  SkeletonRow,
  useToast,
} from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";
import { Pressable } from "react-native";

function CoachSkeleton() {
  return (
    <View className="gap-4 px-4 pt-2">
      <Skeleton width="100%" height={140} borderRadius={16} />
      <Skeleton width={160} height={18} />
      {[0, 1].map((i) => (
        <Skeleton key={i} width="100%" height={120} borderRadius={16} />
      ))}
    </View>
  );
}

export default function CoachScreen() {
  const toast = useToast();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteCode, setInviteCode] = useState("");
  const [profileCoach, setProfileCoach] = useState<CoachDirectoryEntry | null>(null);
  const [messagesOpen, setMessagesOpen] = useState(false);
  const [messageDraft, setMessageDraft] = useState("");
  const [disconnectOpen, setDisconnectOpen] = useState(false);

  const mine = useQuery({
    queryKey: queryKeys.coach.mine,
    queryFn: api.coach.mine,
    staleTime: 10 * 60 * 1000,
  });
  const hasCoach = Boolean(mine.data?.coach);

  const directory = useQuery({
    queryKey: queryKeys.coach.directory(),
    queryFn: () => api.coach.directory({ limit: 20 }),
    staleTime: 10 * 60 * 1000,
    enabled: mine.isSuccess && !hasCoach,
  });

  const messages = useQuery({
    queryKey: queryKeys.coach.messages,
    queryFn: api.coach.messages,
    staleTime: 60 * 1000,
    enabled: hasCoach && messagesOpen,
  });

  useEffect(() => {
    if (mine.isSuccess && !hasCoach) trackEvent("coach_directory_viewed");
  }, [mine.isSuccess, hasCoach]);

  const connect = useMutation({
    mutationFn: (code: string) => api.coach.connect(code),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setInviteOpen(false);
      setInviteCode("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.coach.mine });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const disconnect = useMutation({
    mutationFn: () => api.coach.disconnect(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.coach.mine });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      toast.show({ message: "Coach disconnected.", variant: "info" });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const sendMessage = useMutation({
    mutationFn: (body: string) => api.coach.sendMessage(body),
    onSuccess: () => {
      setMessageDraft("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.coach.messages });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const openBooking = useCallback((url: string) => {
    if (!url) return;
    trackEvent("coach_intro_booked");
    void WebBrowser.openBrowserAsync(url);
  }, []);

  if (mine.isLoading) {
    return (
      <Screen>
        <Text className="px-4 py-2 font-sans text-xl font-bold text-foreground">Coach</Text>
        <CoachSkeleton />
      </Screen>
    );
  }
  if (mine.isError) {
    return (
      <Screen>
        <Text className="px-4 py-2 font-sans text-xl font-bold text-foreground">Coach</Text>
        <ErrorState onRetry={() => void mine.refetch()} />
      </Screen>
    );
  }

  const coach = mine.data?.coach ?? null;
  const directoryGated =
    directory.isError && directory.error instanceof ApiError && directory.error.status === 403;

  return (
    <Screen>
      <Text className="px-4 py-2 font-sans text-xl font-bold text-foreground">Coach</Text>
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={mine.isRefetching}
            onRefresh={() => {
              void mine.refetch();
              if (!hasCoach) void directory.refetch();
            }}
            tintColor={colors.primary}
          />
        }
      >
        {coach ? (
          <>
            {/* Connected coach */}
            <Card style={{ marginBottom: 12 }}>
              <View className="flex-row items-center gap-3">
                <CoachAvatar
                  avatarUrl={coach.avatarUrl}
                  initials={`${coach.firstName[0] ?? ""}${coach.lastInitial}`.toUpperCase()}
                  size={56}
                />
                <View className="flex-1">
                  <Text className="font-sans text-lg font-semibold text-foreground">
                    {coach.firstName} {coach.lastInitial}.
                  </Text>
                  {coach.specialties[0] ? (
                    <View className="mt-1">
                      <Badge label={coach.specialties[0]} variant="info" />
                    </View>
                  ) : null}
                  <Text className="mt-1 font-sans text-xs text-muted-foreground">
                    Your coach since {formatDate(coach.connectedAt)}
                  </Text>
                </View>
              </View>
              {coach.bio ? (
                <Text className="mt-3 font-sans text-sm text-muted-foreground">{coach.bio}</Text>
              ) : null}
              <View className="mt-4">
                <Button onPress={() => setMessagesOpen(true)}>Message coach</Button>
              </View>
            </Card>

            {/* Next session */}
            <Card style={{ marginBottom: 12 }}>
              <Text className="font-sans text-base font-semibold text-foreground">Sessions</Text>
              <Text className="mt-1 font-sans text-sm text-muted-foreground">
                Book time with {coach.firstName} whenever you need a check-in.
              </Text>
              {coach.bookingUrl ? (
                <View className="mt-3 self-start">
                  <Button variant="secondary" size="sm" onPress={() => openBooking(coach.bookingUrl)}>
                    Schedule a session
                  </Button>
                </View>
              ) : (
                <Text className="mt-2 font-sans text-xs text-muted-foreground">
                  Your coach hasn&apos;t set up online booking — send them a message instead.
                </Text>
              )}
            </Card>

            <Pressable
              accessibilityRole="button"
              onPress={() => setDisconnectOpen(true)}
              className="items-center justify-center active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET }}
            >
              <Text className="font-sans text-xs text-muted-foreground">Disconnect coach</Text>
            </Pressable>
          </>
        ) : (
          <>
            {/* No coach */}
            <Card style={{ marginBottom: 16 }}>
              <View className="items-center py-3">
                <Text className="text-5xl">🤝</Text>
                <Text className="mt-3 text-center font-sans text-xl font-bold text-foreground">
                  Work with a financial coach
                </Text>
                <Text className="mt-2 text-center font-sans text-sm text-muted-foreground">
                  A coach connects to your Compound account and helps you hit your goals
                  faster. They can only view your data — they can never make changes.
                </Text>
                <View className="mt-4 w-full gap-2">
                  <Button onPress={() => void directory.refetch()}>Find a coach</Button>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setInviteOpen(true)}
                    className="items-center justify-center active:opacity-70"
                    style={{ minHeight: MIN_TOUCH_TARGET }}
                  >
                    <Text className="font-sans text-sm font-semibold text-primary">
                      I have an invite code
                    </Text>
                  </Pressable>
                </View>
              </View>
            </Card>

            {/* Directory */}
            <Text className="mb-2 font-sans text-base font-semibold text-foreground">
              Available coaches
            </Text>
            {directory.isLoading ? (
              <>
                <SkeletonRow />
                <SkeletonRow />
                <SkeletonRow />
              </>
            ) : directoryGated ? (
              <Card>
                <Text className="font-sans text-sm text-muted-foreground">
                  The coach directory is available with an active subscription.
                </Text>
              </Card>
            ) : directory.isError ? (
              <ErrorState onRetry={() => void directory.refetch()} />
            ) : (directory.data?.coaches.length ?? 0) === 0 ? (
              <Card>
                <Text className="font-sans text-sm text-muted-foreground">
                  No coaches are accepting new clients right now — check back soon.
                </Text>
              </Card>
            ) : (
              directory.data?.coaches.map((c) => (
                <CoachCard key={c.id} coach={c} onViewProfile={() => setProfileCoach(c)} />
              ))
            )}
          </>
        )}
      </ScrollView>

      {/* Invite-code sheet */}
      <BottomSheet isOpen={inviteOpen} onClose={() => setInviteOpen(false)} snapPoints={[0.4, 0.7]}>
        <View className="px-4">
          <Text className="mb-2 font-sans text-lg font-semibold text-foreground">
            Enter your invite code
          </Text>
          <Text className="mb-3 font-sans text-sm text-muted-foreground">
            Your coach can share a connection code from their Compound dashboard.
          </Text>
          <Input
            value={inviteCode}
            onChangeText={setInviteCode}
            placeholder="e.g. COACH-1234"
            autoCapitalize="characters"
            autoCorrect={false}
          />
          <View className="mt-4 pb-6">
            <Button
              onPress={() => connect.mutate(inviteCode.trim())}
              loading={connect.isPending}
              disabled={inviteCode.trim().length === 0}
            >
              Connect
            </Button>
          </View>
        </View>
      </BottomSheet>

      {/* Coach profile sheet */}
      <BottomSheet
        isOpen={profileCoach !== null}
        onClose={() => setProfileCoach(null)}
        snapPoints={[0.55, 0.9]}
      >
        {profileCoach ? (
          <ScrollView className="px-4">
            <View className="items-center">
              <CoachAvatar
                avatarUrl={profileCoach.avatarUrl}
                initials={`${profileCoach.firstName[0] ?? ""}${profileCoach.lastInitial}`.toUpperCase()}
                size={72}
              />
              <Text className="mt-2 font-sans text-xl font-bold text-foreground">
                {profileCoach.firstName} {profileCoach.lastInitial}.
              </Text>
              <View className="mt-2 flex-row flex-wrap justify-center gap-2">
                {profileCoach.specialties.map((s) => (
                  <Badge key={s} label={s} variant="info" />
                ))}
              </View>
            </View>
            {profileCoach.bio ? (
              <Text className="mt-4 font-sans text-sm text-muted-foreground">
                {profileCoach.bio}
              </Text>
            ) : null}
            <View className="mt-5 pb-6">
              <Button
                onPress={() => {
                  if (profileCoach.bookingUrl) {
                    openBooking(profileCoach.bookingUrl);
                  } else {
                    setProfileCoach(null);
                    setInviteOpen(true);
                  }
                }}
              >
                Request coaching
              </Button>
            </View>
          </ScrollView>
        ) : null}
      </BottomSheet>

      {/* Message thread sheet */}
      <BottomSheet isOpen={messagesOpen} onClose={() => setMessagesOpen(false)} snapPoints={[0.7, 0.95]}>
        <View className="flex-1 px-4">
          <Text className="mb-2 font-sans text-lg font-semibold text-foreground">
            {messages.data?.counterpartyName ?? "Your coach"}
          </Text>
          <ScrollView className="flex-1">
            {messages.isLoading ? (
              <>
                <SkeletonRow />
                <SkeletonRow />
              </>
            ) : (messages.data?.messages.length ?? 0) === 0 ? (
              <Text className="py-6 text-center font-sans text-sm text-muted-foreground">
                No messages yet — say hello!
              </Text>
            ) : (
              messages.data?.messages.map((m) => (
                <View
                  key={m.id}
                  className={`mb-2 max-w-[80%] rounded-2xl px-3 py-2 ${m.senderRole === "client" ? "self-end" : "self-start"}`}
                  style={{
                    backgroundColor: m.senderRole === "client" ? colors.primary : colors.muted,
                  }}
                >
                  <Text
                    className="font-sans text-sm"
                    style={{ color: m.senderRole === "client" ? "#FFFFFF" : colors.foreground }}
                  >
                    {m.body}
                  </Text>
                </View>
              ))
            )}
          </ScrollView>
          <View className="flex-row items-end gap-2 pb-4 pt-2">
            <View className="flex-1">
              <Input
                value={messageDraft}
                onChangeText={setMessageDraft}
                placeholder="Write a message..."
                multiline
              />
            </View>
            <Button
              size="md"
              loading={sendMessage.isPending}
              disabled={messageDraft.trim().length === 0}
              onPress={() => sendMessage.mutate(messageDraft.trim())}
            >
              Send
            </Button>
          </View>
        </View>
      </BottomSheet>

      {/* Disconnect confirmation */}
      <ActionSheet
        isOpen={disconnectOpen}
        onClose={() => setDisconnectOpen(false)}
        title="Disconnect your coach? They'll immediately lose view access to your account."
        actions={[
          {
            label: "Disconnect coach",
            variant: "danger",
            onPress: () => disconnect.mutate(),
          },
        ]}
      />
    </Screen>
  );
}
