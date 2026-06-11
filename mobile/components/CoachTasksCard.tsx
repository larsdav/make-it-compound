import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency, formatDate } from "@compound/shared";
import { api } from "../lib/api";
import { queryKeys } from "../constants/queryKeys";
import { queryClient } from "../lib/queryClient";
import { messageForError } from "../lib/errors/messages";
import { Button, Card, useToast } from "./ui";
import { colors } from "../constants/colors";
import { MIN_TOUCH_TARGET } from "../constants/spacing";

/**
 * The CLIENT's view of coach-assigned work on the consumer dashboard:
 * action items to check off + goal proposals to accept/decline. Renders
 * nothing when the user has no coach activity — fail-quiet.
 */
export function CoachTasksCard() {
  const toast = useToast();
  const [deciding, setDeciding] = useState<string | null>(null);

  const items = useQuery({
    queryKey: queryKeys.myActionItems,
    queryFn: api.actionItems.list,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  const proposals = useQuery({
    queryKey: queryKeys.myGoalProposals,
    queryFn: api.goalProposals.list,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  const toggle = useMutation({
    mutationFn: ({ id, status }: { id: string; status: "open" | "done" }) =>
      api.actionItems.setStatus(id, status),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      void queryClient.invalidateQueries({ queryKey: queryKeys.myActionItems });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const decide = async (id: string, decision: "accept" | "decline") => {
    if (deciding) return;
    setDeciding(id);
    try {
      const res = await api.goalProposals.decide(id, decision);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      if (decision === "accept" && res.goalId) {
        toast.show({ message: "Goal created — it's live in your Goals. 🎉", variant: "success" });
        void queryClient.invalidateQueries({ queryKey: queryKeys.goals.all });
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.myGoalProposals });
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
      void queryClient.invalidateQueries({ queryKey: queryKeys.myGoalProposals });
    } finally {
      setDeciding(null);
    }
  };

  const openItems = (items.data?.items ?? []).filter((i) => i.status !== "dismissed");
  const openProposals = proposals.data?.proposals ?? [];
  if (openItems.length === 0 && openProposals.length === 0) return null;

  return (
    <View className="mt-5 px-4">
      <Text className="mb-2 font-sans text-base font-semibold text-foreground">
        From your coach
      </Text>

      {openProposals.map((p) => (
        <Card key={p.id} style={{ marginBottom: 10, backgroundColor: colors.muted }}>
          <Text className="font-sans text-sm font-semibold text-foreground">
            {p.emoji ?? "🎯"} Suggested goal: {p.title} ·{" "}
            {formatCurrency(p.targetCents, { compact: true })}
          </Text>
          {p.rationale ? (
            <Text className="mt-1 font-sans text-sm text-muted-foreground">{p.rationale}</Text>
          ) : null}
          <View className="mt-3 flex-row gap-2">
            <View className="flex-1">
              <Button size="sm" loading={deciding === p.id} onPress={() => void decide(p.id, "accept")}>
                Accept
              </Button>
            </View>
            <View className="flex-1">
              <Button size="sm" variant="ghost" onPress={() => void decide(p.id, "decline")}>
                Decline
              </Button>
            </View>
          </View>
        </Card>
      ))}

      {openItems.length > 0 ? (
        <Card>
          {openItems.map((i, idx) => (
            <View key={i.id} className={`flex-row items-start gap-2 ${idx > 0 ? "mt-1" : ""}`}>
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: i.status === "done" }}
                onPress={() =>
                  toggle.mutate({ id: i.id, status: i.status === "done" ? "open" : "done" })
                }
                className="items-center justify-center active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET, minWidth: 32 }}
              >
                <Text className="text-lg">{i.status === "done" ? "☑" : "☐"}</Text>
              </Pressable>
              <View className="flex-1 pt-2.5">
                <Text
                  className="font-sans text-sm text-foreground"
                  style={
                    i.status === "done"
                      ? { textDecorationLine: "line-through", color: colors.mutedForeground }
                      : undefined
                  }
                >
                  {i.title}
                </Text>
                {i.detail ? (
                  <Text className="font-sans text-xs text-muted-foreground" numberOfLines={2}>
                    {i.detail}
                  </Text>
                ) : null}
                {i.dueDate ? (
                  <Text className="font-sans text-xs text-muted-foreground">
                    Due {formatDate(i.dueDate)}
                  </Text>
                ) : null}
              </View>
            </View>
          ))}
        </Card>
      ) : null}
    </View>
  );
}
