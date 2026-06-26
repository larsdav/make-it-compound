import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatDate } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import {
  ActionSheet,
  Badge,
  BottomSheet,
  Button,
  Card,
  ErrorState,
  Input,
  useToast,
} from "@/components/ui";
import { CardListSkeleton } from "@/components/skeletons";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

export default function HouseholdSettingsScreen() {
  const toast = useToast();
  const { user } = useCurrentUser();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [removeTarget, setRemoveTarget] = useState<{ userId: string; name: string } | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);

  const household = useQuery({
    queryKey: queryKeys.household,
    queryFn: api.household.get,
    staleTime: 15 * 60 * 1000,
  });

  const invite = useMutation({
    mutationFn: (email: string) => api.household.invite(email),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setInviteOpen(false);
      setInviteEmail("");
      toast.show({ message: "Invitation sent.", variant: "success" });
      void queryClient.invalidateQueries({ queryKey: queryKeys.household });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const removeMember = useMutation({
    mutationFn: (memberId: string) => api.household.removeMember(memberId),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.household });
      // Shared budgets/categories re-scope after a membership change.
      void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const leave = useMutation({
    mutationFn: () => api.household.leave(),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({ message: "You've left the household.", variant: "success" });
      // Everything household-scoped re-resolves to the member's own data.
      void queryClient.invalidateQueries();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  if (household.isLoading) {
    return (
      <Screen>
        <Header title="Household" />
        <CardListSkeleton label="Loading household" rows={2} />
      </Screen>
    );
  }
  if (household.isError || !household.data) {
    return (
      <Screen>
        <Header title="Household" />
        <ErrorState onRetry={() => void household.refetch()} />
      </Screen>
    );
  }

  const { members, pendingInvites } = household.data;
  const isOwner = members.find((m) => m.userId === user?.id)?.isOwner ?? false;
  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inviteEmail.trim());

  return (
    <Screen>
      <Header title="Household" />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
        <Card>
          {members.map((m, i) => (
            <View
              key={m.userId}
              className={`flex-row items-center gap-3 py-3 ${i > 0 ? "border-t border-border" : ""}`}
            >
              <View
                className="items-center justify-center rounded-full"
                style={{ width: 40, height: 40, backgroundColor: colors.muted }}
              >
                <Text className="font-sans text-base font-semibold text-primary">
                  {(m.fullName ?? m.email)[0]?.toUpperCase() ?? "?"}
                </Text>
              </View>
              <View className="flex-1">
                <Text className="font-sans text-base font-medium text-foreground" numberOfLines={1}>
                  {m.fullName ?? m.email}
                </Text>
                <Text className="font-sans text-xs text-muted-foreground">
                  Joined {formatDate(m.joinedAt)}
                </Text>
              </View>
              {m.isOwner ? (
                <Badge label="Owner" variant="info" />
              ) : isOwner && m.userId !== user?.id ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${m.fullName ?? m.email}`}
                  onPress={() =>
                    setRemoveTarget({ userId: m.userId, name: m.fullName ?? m.email })
                  }
                  className="items-center justify-center active:opacity-70"
                  style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
                >
                  <Text className="font-sans text-sm font-medium" style={{ color: colors.danger }}>
                    Remove
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ))}
        </Card>

        {pendingInvites.length > 0 ? (
          <Card style={{ marginTop: 12 }}>
            <Text className="mb-2 font-sans text-sm font-semibold text-foreground">
              Pending invites
            </Text>
            {pendingInvites.map((inv) => (
              <Text key={inv.email} className="py-1 font-sans text-sm text-muted-foreground">
                {inv.email} · sent {formatDate(inv.sentAt)}
              </Text>
            ))}
          </Card>
        ) : null}

        <View className="mt-4">
          {isOwner ? (
            <Button onPress={() => setInviteOpen(true)}>Invite to household</Button>
          ) : (
            <Button variant="danger" onPress={() => setLeaveOpen(true)} loading={leave.isPending}>
              Leave household
            </Button>
          )}
        </View>
        <Text className="mt-3 font-sans text-xs text-muted-foreground">
          {isOwner
            ? "Household members share budgets, categories, and account visibility — and one subscription covers everyone."
            : "You share this household's budgets and account visibility, covered by the owner's subscription. Only the owner can invite new members."}
        </Text>
      </ScrollView>

      {/* Invite sheet */}
      <BottomSheet isOpen={inviteOpen} onClose={() => setInviteOpen(false)} snapPoints={[0.45, 0.9]}>
        <View className="px-4">
          <Text className="mb-1 font-sans text-lg font-semibold text-foreground">
            Invite to your household
          </Text>
          <Text className="mb-3 font-sans text-xs text-muted-foreground">
            They&apos;ll get an email invitation; once they accept, you both see the same shared
            budget.
          </Text>
          <Input
            label="Email"
            value={inviteEmail}
            onChangeText={setInviteEmail}
            placeholder="partner@example.com"
            inputMode="email"
            keyboardType="email-address"
            textContentType="emailAddress"
            autoComplete="email"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="send"
            onSubmitEditing={() => {
              if (emailValid) invite.mutate(inviteEmail.trim());
            }}
          />
          <View className="mt-5 pb-6">
            <Button
              onPress={() => invite.mutate(inviteEmail.trim())}
              loading={invite.isPending}
              disabled={!emailValid}
            >
              Send invitation
            </Button>
          </View>
        </View>
      </BottomSheet>

      {/* Leave confirmation */}
      <ActionSheet
        isOpen={leaveOpen}
        onClose={() => setLeaveOpen(false)}
        title="Leave this household? You keep your own data, but lose the shared budget view and coverage under the owner's plan."
        actions={[
          {
            label: "Leave Household",
            variant: "danger",
            onPress: () => {
              leave.mutate();
              setLeaveOpen(false);
            },
          },
        ]}
      />

      {/* Remove confirmation */}
      <ActionSheet
        isOpen={removeTarget !== null}
        onClose={() => setRemoveTarget(null)}
        title={
          removeTarget
            ? `Remove ${removeTarget.name} from the household? They keep their own account; shared visibility ends.`
            : undefined
        }
        actions={[
          {
            label: "Remove Member",
            variant: "danger",
            onPress: () => {
              if (removeTarget) removeMember.mutate(removeTarget.userId);
              setRemoveTarget(null);
            },
          },
        ]}
      />
    </Screen>
  );
}
