import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";

import * as Haptics from "expo-haptics";
import { formatCurrency, formatDate } from "@compound/shared";
import { api } from "../lib/api";
import { queryKeys } from "../constants/queryKeys";
import { queryClient } from "../lib/queryClient";
import { messageForError } from "../lib/errors/messages";
import {
  ActionSheet,
  Badge,
  BottomSheet,
  Button,
  Card,
  CurrencyInput,
  DateField,
  Input,
  SkeletonRow,
  useToast,
} from "./ui";
import { colors } from "../constants/colors";
import { MIN_TOUCH_TARGET } from "../constants/spacing";

const CADENCES = [
  { value: "weekly", label: "Weekly" },
  { value: "biweekly", label: "Biweekly" },
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "off", label: "Off" },
] as const;

/** Sensible default when scheduling a first next-session: tomorrow, 9 AM
 *  local (the picker edits the day and keeps this time). */
function defaultNextSession(): Date {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d;
}

/**
 * Coach-side workflow card on the client dashboard: action items
 * (assign/done/dismiss), goal proposals (propose/withdraw), and meeting
 * cadence — the mobile mirror of the web client page's workflow column.
 */
export function CoachWorkflows({ clientId }: { clientId: string }) {
  const toast = useToast();
  const [addItemOpen, setAddItemOpen] = useState(false);
  const [itemTitle, setItemTitle] = useState("");
  const [itemDetail, setItemDetail] = useState("");
  const [itemHasDue, setItemHasDue] = useState(false);
  const [itemDue, setItemDue] = useState<Date>(new Date());
  const [dismissTarget, setDismissTarget] = useState<string | null>(null);

  const [proposeOpen, setProposeOpen] = useState(false);
  const [propTitle, setPropTitle] = useState("");
  const [propRationale, setPropRationale] = useState("");
  const [propCents, setPropCents] = useState<number | null>(null);
  const [withdrawTarget, setWithdrawTarget] = useState<string | null>(null);

  // Next-session datetime (drives the 24h auto-brief cron, web parity). Seeded
  // from the saved cadence; DateField edits the day and preserves the time.
  const [nextAt, setNextAt] = useState<Date | null>(null);
  const [nextAtSeeded, setNextAtSeeded] = useState(false);

  const items = useQuery({
    queryKey: queryKeys.coach.clients.actionItems(clientId),
    queryFn: () => api.coach.getActionItems(clientId),
    enabled: clientId.length > 0,
    staleTime: 60 * 1000,
  });
  const proposals = useQuery({
    queryKey: queryKeys.coach.clients.goalProposals(clientId),
    queryFn: () => api.coach.getGoalProposals(clientId),
    enabled: clientId.length > 0,
    staleTime: 60 * 1000,
  });
  const cadence = useQuery({
    queryKey: queryKeys.coach.clients.cadence(clientId),
    queryFn: () => api.coach.getCadence(clientId),
    enabled: clientId.length > 0,
    staleTime: 5 * 60 * 1000,
  });

  const invalidateItems = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.coach.clients.actionItems(clientId) });
  const invalidateProposals = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.coach.clients.goalProposals(clientId) });

  const createItem = useMutation({
    mutationFn: () =>
      api.coach.createActionItem(clientId, {
        title: itemTitle.trim(),
        detail: itemDetail.trim() || null,
        dueDate: itemHasDue
          ? `${itemDue.getFullYear()}-${String(itemDue.getMonth() + 1).padStart(2, "0")}-${String(itemDue.getDate()).padStart(2, "0")}`
          : null,
      }),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setAddItemOpen(false);
      setItemTitle("");
      setItemDetail("");
      setItemHasDue(false);
      void invalidateItems();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const toggleItem = useMutation({
    mutationFn: ({ itemId, status }: { itemId: string; status: "open" | "done" }) =>
      api.coach.updateActionItem(clientId, itemId, { status }),
    onSuccess: () => void invalidateItems(),
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const dismissItem = useMutation({
    mutationFn: (itemId: string) => api.coach.dismissActionItem(clientId, itemId),
    onSuccess: () => void invalidateItems(),
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const propose = useMutation({
    mutationFn: () =>
      api.coach.proposeGoal(clientId, {
        title: propTitle.trim(),
        rationale: propRationale.trim() || null,
        targetCents: propCents ?? 0,
      }),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setProposeOpen(false);
      setPropTitle("");
      setPropRationale("");
      setPropCents(null);
      void invalidateProposals();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const withdraw = useMutation({
    mutationFn: (proposalId: string) => api.coach.withdrawGoalProposal(clientId, proposalId),
    onSuccess: () => void invalidateProposals(),
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const setCadence = useMutation({
    mutationFn: (body: { cadence: (typeof CADENCES)[number]["value"]; nextSessionAt?: string | null }) =>
      api.coach.setCadence(clientId, body),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      void queryClient.invalidateQueries({ queryKey: queryKeys.coach.clients.cadence(clientId) });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const openItems = (items.data?.items ?? []).filter((i) => i.status !== "dismissed");
  const currentCadence = cadence.data?.cadence?.cadence ?? "off";

  // Seed the next-session picker once the cadence row loads.
  useEffect(() => {
    if (cadence.data && !nextAtSeeded) {
      const iso = cadence.data.cadence?.nextSessionAt;
      setNextAt(iso ? new Date(iso) : null);
      setNextAtSeeded(true);
    }
  }, [cadence.data, nextAtSeeded]);

  return (
    <>
      {/* Action items */}
      <Card style={{ marginBottom: 12 }}>
        <View className="flex-row items-center justify-between">
          <Text className="font-sans text-base font-semibold text-foreground">Action items</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Assign action item"
            onPress={() => setAddItemOpen(true)}
            className="items-center justify-center active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
          >
            <Text className="font-sans text-xl font-semibold text-primary">＋</Text>
          </Pressable>
        </View>
        {items.isLoading ? (
          <SkeletonRow />
        ) : openItems.length === 0 ? (
          <Text className="font-sans text-sm text-muted-foreground">
            Nothing assigned — give this client a between-sessions task.
          </Text>
        ) : (
          openItems.map((i) => (
            <View key={i.id} className="mt-2 flex-row items-start gap-2">
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: i.status === "done" }}
                onPress={() =>
                  toggleItem.mutate({ itemId: i.id, status: i.status === "done" ? "open" : "done" })
                }
                className="items-center justify-center active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET, minWidth: 32 }}
              >
                <Text className="text-lg">{i.status === "done" ? "☑" : "☐"}</Text>
              </Pressable>
              <View className="flex-1 pt-2.5">
                <Text
                  className="font-sans text-sm text-foreground"
                  style={i.status === "done" ? { textDecorationLine: "line-through", color: colors.mutedForeground } : undefined}
                >
                  {i.title}
                </Text>
                {i.dueDate ? (
                  <Text className="font-sans text-xs text-muted-foreground">
                    Due {formatDate(i.dueDate)}
                  </Text>
                ) : null}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Dismiss item"
                onPress={() => setDismissTarget(i.id)}
                className="items-center justify-center active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET, minWidth: 32 }}
              >
                <Text className="font-sans text-base text-muted-foreground">✕</Text>
              </Pressable>
            </View>
          ))
        )}
      </Card>

      {/* Goal proposals */}
      <Card style={{ marginBottom: 12 }}>
        <View className="flex-row items-center justify-between">
          <Text className="font-sans text-base font-semibold text-foreground">Goal proposals</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Propose a goal"
            onPress={() => setProposeOpen(true)}
            className="items-center justify-center active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
          >
            <Text className="font-sans text-xl font-semibold text-primary">＋</Text>
          </Pressable>
        </View>
        {proposals.isLoading ? (
          <SkeletonRow />
        ) : (proposals.data?.proposals.length ?? 0) === 0 ? (
          <Text className="font-sans text-sm text-muted-foreground">
            Suggest a savings goal — the client accepts or declines from their app.
          </Text>
        ) : (
          proposals.data!.proposals.slice(0, 5).map((p) => (
            <View key={p.id} className="mt-2 flex-row items-center justify-between">
              <View className="flex-1 pr-2">
                <Text className="font-sans text-sm text-foreground" numberOfLines={1}>
                  {p.emoji ?? "🎯"} {p.title} · {formatCurrency(p.targetCents, { compact: true })}
                </Text>
              </View>
              {p.status === "proposed" ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setWithdrawTarget(p.id)}
                  className="items-center justify-center active:opacity-70"
                  style={{ minHeight: MIN_TOUCH_TARGET }}
                >
                  <Text className="font-sans text-xs font-medium text-muted-foreground">
                    Withdraw
                  </Text>
                </Pressable>
              ) : (
                <Badge
                  label={p.status === "accepted" ? "Accepted" : p.status === "declined" ? "Declined" : "Withdrawn"}
                  variant={p.status === "accepted" ? "success" : "default"}
                />
              )}
            </View>
          ))
        )}
      </Card>

      {/* Meeting cadence */}
      <Card style={{ marginBottom: 12 }}>
        <Text className="font-sans text-base font-semibold text-foreground">Meeting cadence</Text>
        <View className="mt-2 flex-row flex-wrap gap-2">
          {CADENCES.map((c) => (
            <Pressable
              key={c.value}
              accessibilityRole="button"
              accessibilityState={{ selected: currentCadence === c.value }}
              onPress={() =>
                setCadence.mutate({
                  cadence: c.value,
                  // Switching to "off" clears the next session; otherwise keep it.
                  nextSessionAt: c.value === "off" ? null : (nextAt ? nextAt.toISOString() : null),
                })
              }
              className="items-center justify-center rounded-full px-4"
              style={{
                minHeight: MIN_TOUCH_TARGET - 10,
                backgroundColor: currentCadence === c.value ? colors.primary : colors.surface,
                borderWidth: 1,
                borderColor: currentCadence === c.value ? colors.primary : colors.border,
              }}
            >
              <Text
                className="font-sans text-xs font-medium"
                style={{ color: currentCadence === c.value ? colors.onPrimary : colors.foreground }}
              >
                {c.label}
              </Text>
            </Pressable>
          ))}
        </View>

        {/* Next session — drives the pre-session AI brief email (24h before).
            Hidden when there's no schedule. */}
        {currentCadence !== "off" ? (
          <View className="mt-4">
            <DateField
              label="Next session"
              value={nextAt ?? defaultNextSession()}
              minimumDate={new Date()}
              accessibilityLabel="Next session date"
              onChange={(d) => {
                setNextAt(d);
                setNextAtSeeded(true);
                setCadence.mutate({ cadence: currentCadence, nextSessionAt: d.toISOString() });
              }}
            />
            <Text className="mt-1 font-sans text-xs text-muted-foreground">
              {nextAt
                ? `We'll email you the pre-session brief ~24h before, on ${formatDate(nextAt.toISOString())}.`
                : "Pick a date to schedule the next session and get a pre-session brief."}
            </Text>
          </View>
        ) : null}
      </Card>

      {/* Assign action item sheet */}
      <BottomSheet isOpen={addItemOpen} onClose={() => setAddItemOpen(false)} snapPoints={[0.6, 0.9]}>
        <View className="px-4">
          <Text className="mb-3 font-sans text-lg font-semibold text-foreground">
            Assign an action item
          </Text>
          <Input label="Task" value={itemTitle} onChangeText={setItemTitle} maxLength={200} placeholder="e.g. Set up the emergency-fund transfer" />
          <View className="mt-3">
            <Input label="Detail (optional)" value={itemDetail} onChangeText={setItemDetail} maxLength={2000} multiline />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ checked: itemHasDue }}
            onPress={() => setItemHasDue((v) => !v)}
            className="mt-3 flex-row items-center gap-2 active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET }}
          >
            <Text className="font-sans text-base">{itemHasDue ? "☑" : "☐"}</Text>
            <Text className="font-sans text-sm font-medium text-foreground">Set a due date</Text>
          </Pressable>
          {itemHasDue ? (
            <DateField value={itemDue} minimumDate={new Date()} onChange={setItemDue} />
          ) : null}
          <View className="mt-4 pb-6">
            <Button
              onPress={() => createItem.mutate()}
              loading={createItem.isPending}
              disabled={itemTitle.trim().length === 0}
            >
              Assign
            </Button>
          </View>
        </View>
      </BottomSheet>

      {/* Propose goal sheet */}
      <BottomSheet isOpen={proposeOpen} onClose={() => setProposeOpen(false)} snapPoints={[0.6, 0.9]}>
        <View className="px-4">
          <Text className="mb-3 font-sans text-lg font-semibold text-foreground">
            Propose a goal
          </Text>
          <Input label="Goal" value={propTitle} onChangeText={setPropTitle} maxLength={100} placeholder="e.g. 3-month emergency fund" />
          <View className="mt-3">
            <CurrencyInput label="Target Amount" valueCents={propCents} onChangeCents={setPropCents} />
          </View>
          <View className="mt-3">
            <Input
              label="Why This Goal (optional)"
              value={propRationale}
              onChangeText={setPropRationale}
              maxLength={1000}
              multiline
              placeholder="The client sees this with the proposal."
            />
          </View>
          <View className="mt-4 pb-6">
            <Button
              onPress={() => propose.mutate()}
              loading={propose.isPending}
              disabled={propTitle.trim().length === 0 || !propCents || propCents <= 0}
            >
              Send proposal
            </Button>
          </View>
        </View>
      </BottomSheet>

      <ActionSheet
        isOpen={dismissTarget !== null}
        onClose={() => setDismissTarget(null)}
        title="Dismiss this action item?"
        actions={[
          {
            label: "Dismiss",
            variant: "danger",
            onPress: () => {
              if (dismissTarget) dismissItem.mutate(dismissTarget);
              setDismissTarget(null);
            },
          },
        ]}
      />
      <ActionSheet
        isOpen={withdrawTarget !== null}
        onClose={() => setWithdrawTarget(null)}
        title="Withdraw this proposal?"
        actions={[
          {
            label: "Withdraw",
            variant: "danger",
            onPress: () => {
              if (withdrawTarget) withdraw.mutate(withdrawTarget);
              setWithdrawTarget(null);
            },
          },
        ]}
      />
    </>
  );
}
