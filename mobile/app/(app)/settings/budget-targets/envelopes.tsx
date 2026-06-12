import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import ReanimatedSwipeable from "react-native-gesture-handler/ReanimatedSwipeable";
import { useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import {
  Button,
  Card,
  CurrencyInput,
  ErrorState,
  Input,
  SkeletonRow,
  useToast,
} from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";
import { BucketLinkSheet } from "@/components/BucketLinkSheet";

function invalidateEnvelopes() {
  void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.envelopeSummary });
  void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.targets });
  void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
}

/**
 * Envelope editor (post-setup, mirrors web /app/settings/budget): tap a row
 * to rename or change monthly funding (funding changes apply from NEXT month
 * — the current month's snapshot is frozen), swipe to archive (soft delete —
 * history and transaction assignments are kept), add new envelopes below.
 */
export default function EnvelopeTargetsScreen() {
  const toast = useToast();
  const state = useQuery({
    queryKey: queryKeys.budgetMethod.targets,
    queryFn: api.budgetMethod.targets.state,
    staleTime: 15 * 1000,
  });

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editFundingCents, setEditFundingCents] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newFundingCents, setNewFundingCents] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [linkSheetFor, setLinkSheetFor] = useState<string | null>(null);

  const envelopes = state.data?.envelope?.envelopes ?? [];
  const linkSheetEnvelope = envelopes.find((e) => e.id === linkSheetFor) ?? null;
  const fundedTotalCents = envelopes.reduce((sum, e) => sum + e.monthlyFundingCents, 0);

  function startEdit(e: { id: string; name: string; monthlyFundingCents: number }) {
    setEditingId(e.id);
    setEditName(e.name);
    setEditFundingCents(e.monthlyFundingCents);
  }

  async function commitEdit() {
    if (!editingId) return;
    const current = envelopes.find((e) => e.id === editingId);
    setEditingId(null);
    if (!current) return;
    const name = editName.trim();
    const patch: { name?: string; monthlyFundingCents?: number } = {};
    if (name && name !== current.name) patch.name = name;
    if (editFundingCents !== null && editFundingCents !== current.monthlyFundingCents) {
      patch.monthlyFundingCents = editFundingCents;
    }
    if (Object.keys(patch).length === 0) return;
    try {
      await api.budgetMethod.targets.updateEnvelope(editingId, patch);
      if (patch.monthlyFundingCents !== undefined) {
        toast.show({ message: "Saved — new funding starts next month", variant: "success" });
      }
      invalidateEnvelopes();
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    }
  }

  async function addEnvelope() {
    const name = newName.trim();
    if (!name) {
      toast.show({ message: "Give the envelope a name", variant: "error" });
      return;
    }
    setBusy(true);
    try {
      await api.budgetMethod.targets.addEnvelope({
        name,
        monthlyFundingCents: newFundingCents ?? 0,
      });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setAdding(false);
      setNewName("");
      setNewFundingCents(null);
      invalidateEnvelopes();
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setBusy(false);
    }
  }

  async function archive(e: { id: string; name: string }) {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setBusy(true);
    try {
      await api.budgetMethod.targets.archiveEnvelope(e.id);
      toast.show({ message: `Archived ${e.name} — history is kept`, variant: "success" });
      invalidateEnvelopes();
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setBusy(false);
    }
  }

  if (state.isError) {
    return (
      <Screen>
        <Header title="Envelopes" />
        <ErrorState onRetry={() => void state.refetch()} />
      </Screen>
    );
  }

  return (
    <Screen>
      <Header title="Envelopes" />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 16 }}>
        {state.isLoading ? (
          <Card>{[0, 1, 2, 3].map((i) => <SkeletonRow key={i} />)}</Card>
        ) : (
          <>
            <Text className="mb-3 font-sans text-xs text-muted-foreground">
              Funding changes start next month — this month&apos;s envelopes keep the amount they
              opened with. Archiving keeps history and transaction assignments.
            </Text>
            <View className="gap-2">
              {envelopes.map((e) =>
                editingId === e.id ? (
                  <Card key={e.id}>
                    <Input
                      value={editName}
                      onChangeText={setEditName}
                      placeholder="Envelope name"
                      accessibilityLabel="Envelope name"
                      autoFocus
                    />
                    <View className="mt-2">
                      <CurrencyInput
                        valueCents={editFundingCents}
                        onChangeCents={setEditFundingCents}
                        accessibilityLabel={`Monthly funding for ${e.name}`}
                      />
                    </View>
                    <View className="mt-3 flex-row gap-3">
                      <View className="flex-1">
                        <Button size="sm" onPress={() => void commitEdit()}>
                          Done
                        </Button>
                      </View>
                      <View className="flex-1">
                        <Button size="sm" variant="secondary" onPress={() => setEditingId(null)}>
                          Cancel
                        </Button>
                      </View>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Link ${e.name} to a goal or debt`}
                      onPress={() => { setEditingId(null); setLinkSheetFor(e.id); }}
                      className="mt-3 items-start justify-center"
                      style={{ minHeight: MIN_TOUCH_TARGET }}
                    >
                      <Text className="font-sans text-sm font-semibold" style={{ color: colors.primary }}>
                        {e.linkedTarget ? `Linked to ${e.linkedTarget.name} · change` : "Link to a goal or debt"}
                      </Text>
                    </Pressable>
                  </Card>
                ) : (
                  <ReanimatedSwipeable
                    key={e.id}
                    friction={2}
                    rightThreshold={60}
                    overshootRight={false}
                    renderRightActions={() => (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Archive ${e.name}`}
                        disabled={busy}
                        onPress={() => void archive(e)}
                        className="items-center justify-center rounded-2xl px-6"
                        style={{ backgroundColor: colors.danger, minHeight: MIN_TOUCH_TARGET }}
                      >
                        <Text className="font-sans text-sm font-semibold text-white">Archive</Text>
                      </Pressable>
                    )}
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Edit ${e.name}`}
                      onPress={() => startEdit(e)}
                      className="flex-row items-center justify-between rounded-2xl border border-border bg-surface px-4 active:opacity-80"
                      style={{ minHeight: MIN_TOUCH_TARGET + 12 }}
                    >
                      <View className="flex-1 pr-3">
                        <Text className="font-sans text-base text-foreground" numberOfLines={1}>
                          {e.name}
                        </Text>
                        {e.linkedTarget ? (
                          <Text className="font-sans text-xs" style={{ color: colors.primary }} numberOfLines={1}>
                            → {e.linkedTarget.name}
                          </Text>
                        ) : null}
                      </View>
                      <Text className="font-sans text-base font-semibold text-foreground">
                        {formatCurrency(e.monthlyFundingCents)}
                      </Text>
                    </Pressable>
                  </ReanimatedSwipeable>
                ),
              )}
            </View>

            <View className="mt-4">
              {adding ? (
                <Card>
                  <Input
                    value={newName}
                    onChangeText={setNewName}
                    placeholder="Envelope name"
                    accessibilityLabel="New envelope name"
                  />
                  <View className="mt-2">
                    <CurrencyInput
                      valueCents={newFundingCents}
                      onChangeCents={setNewFundingCents}
                      accessibilityLabel="Monthly funding for the new envelope"
                    />
                  </View>
                  <View className="mt-3 flex-row gap-3">
                    <View className="flex-1">
                      <Button size="sm" loading={busy} onPress={() => void addEnvelope()}>
                        Add
                      </Button>
                    </View>
                    <View className="flex-1">
                      <Button size="sm" variant="secondary" onPress={() => setAdding(false)}>
                        Cancel
                      </Button>
                    </View>
                  </View>
                </Card>
              ) : (
                <Button variant="secondary" onPress={() => setAdding(true)}>
                  Add envelope
                </Button>
              )}
            </View>
          </>
        )}
      </ScrollView>

      {/* Monthly funding total, pinned under the list. */}
      {state.data?.envelope ? (
        <View className="border-t border-border bg-surface px-4 py-3">
          <View className="flex-row items-center justify-between">
            <Text className="font-sans text-xs text-muted-foreground">Monthly funding</Text>
            <Text className="font-sans text-sm font-semibold text-foreground">
              {formatCurrency(fundedTotalCents)}
            </Text>
          </View>
        </View>
      ) : null}

      {linkSheetEnvelope ? (
        <BucketLinkSheet
          isOpen
          onClose={() => setLinkSheetFor(null)}
          method="envelope"
          bucketId={linkSheetEnvelope.id}
          bucketName={linkSheetEnvelope.name}
          linked={linkSheetEnvelope.linkedTarget ?? null}
        />
      ) : null}
    </Screen>
  );
}
