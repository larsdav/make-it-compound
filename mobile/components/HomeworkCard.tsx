import { useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatDate } from "@compound/shared";
import { api } from "../lib/api";
import { queryKeys } from "../constants/queryKeys";
import { queryClient } from "../lib/queryClient";
import { messageForError } from "../lib/errors/messages";
import { Button, Card, useToast } from "./ui";
import { colors } from "../constants/colors";
import { MIN_TOUCH_TARGET } from "../constants/spacing";

/**
 * The CLIENT's view of coach-assigned homework on the consumer dashboard.
 * Mirrors web HomeworkCard — expandable assignments with done-toggle and
 * a response note textarea. Renders nothing when there are no open assignments.
 */
export function HomeworkCard() {
  const toast = useToast();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [editingNote, setEditingNote] = useState<Record<string, string>>({});
  const [savingNote, setSavingNote] = useState<string | null>(null);

  const assignments = useQuery({
    queryKey: queryKeys.myAssignments,
    queryFn: api.assignments.list,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  const toggle = useMutation({
    mutationFn: ({ id, status }: { id: string; status: "open" | "done" }) =>
      api.assignments.setStatus(id, status),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      void queryClient.invalidateQueries({ queryKey: queryKeys.myAssignments });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const saveNote = async (id: string) => {
    const note = editingNote[id] ?? "";
    setSavingNote(id);
    try {
      await api.assignments.setNote(id, note);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      void queryClient.invalidateQueries({ queryKey: queryKeys.myAssignments });
      // Remove from draft state — saved copy is now server-authoritative.
      setEditingNote((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setSavingNote(null);
    }
  };

  const open = (assignments.data?.assignments ?? []).filter(
    (a) => a.status !== "dismissed",
  );

  if (open.length === 0) return null;

  return (
    <View className="mt-5 px-4">
      <Text className="mb-2 font-sans text-base font-semibold text-foreground">
        Homework from your coach
      </Text>
      <Card style={{ paddingHorizontal: 0, paddingVertical: 4 }}>
        {open.map((a, idx) => {
          const isExpanded = expanded === a.id;
          const isDone = a.status === "done";
          // Draft note wins over server value while the user is editing.
          const noteValue = editingNote[a.id] ?? a.clientNote ?? "";
          const hasUnsavedNote = a.id in editingNote && editingNote[a.id] !== (a.clientNote ?? "");

          return (
            <View
              key={a.id}
              style={idx > 0 ? { borderTopWidth: 1, borderTopColor: colors.border } : undefined}
            >
              {/* Row: checkbox + title + due date + expand toggle */}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${a.title}${isDone ? ", done" : ""}. Tap to ${isExpanded ? "collapse" : "expand"}.`}
                onPress={() => setExpanded(isExpanded ? null : a.id)}
                className="flex-row items-center gap-2 px-4 active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET }}
              >
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: isDone }}
                  accessibilityLabel={isDone ? "Mark as not done" : "Mark as done"}
                  onPress={(e) => {
                    e.stopPropagation();
                    toggle.mutate({ id: a.id, status: isDone ? "open" : "done" });
                  }}
                  className="items-center justify-center active:opacity-70"
                  style={{ minHeight: MIN_TOUCH_TARGET, minWidth: 32 }}
                >
                  <Text className="text-lg">{isDone ? "☑" : "☐"}</Text>
                </Pressable>

                <View className="flex-1">
                  <Text
                    className="font-sans text-sm text-foreground"
                    style={isDone ? { textDecorationLine: "line-through", color: colors.mutedForeground } : undefined}
                    numberOfLines={isExpanded ? undefined : 2}
                  >
                    {a.title}
                  </Text>
                  {a.dueDate ? (
                    <Text className="font-sans text-xs text-muted-foreground">
                      Due {formatDate(a.dueDate)}
                    </Text>
                  ) : null}
                </View>

                <Text className="font-sans text-base text-muted-foreground">
                  {isExpanded ? "▲" : "▼"}
                </Text>
              </Pressable>

              {/* Expanded body + note editor */}
              {isExpanded ? (
                <View className="pb-4 pl-14 pr-4">
                  {a.body ? (
                    <ScrollView
                      nestedScrollEnabled
                      style={{ maxHeight: 160 }}
                    >
                      <Text className="font-sans text-sm text-muted-foreground">{a.body}</Text>
                    </ScrollView>
                  ) : null}

                  <Text className="mt-3 mb-1 font-sans text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                    Your response
                  </Text>
                  <TextInput
                    value={noteValue}
                    onChangeText={(text) =>
                      setEditingNote((prev) => ({ ...prev, [a.id]: text }))
                    }
                    placeholder="Add a note for your coach..."
                    placeholderTextColor={colors.mutedForeground}
                    multiline
                    numberOfLines={3}
                    style={{
                      fontFamily: "sans",
                      fontSize: 14,
                      color: colors.foreground,
                      backgroundColor: colors.muted,
                      borderRadius: 8,
                      padding: 10,
                      minHeight: 72,
                      textAlignVertical: "top",
                    }}
                    accessibilityLabel="Response note for your coach"
                  />
                  {hasUnsavedNote ? (
                    <View className="mt-2 self-start">
                      <Button
                        size="sm"
                        loading={savingNote === a.id}
                        onPress={() => void saveNote(a.id)}
                      >
                        Save note
                      </Button>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>
          );
        })}
      </Card>
    </View>
  );
}
