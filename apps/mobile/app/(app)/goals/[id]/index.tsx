/**
 * Goal detail. Progress, contribute via sheet, edit, delete, mark
 * complete. Calls /api/goals/[id] for fetch, /contribute for adds.
 */

import { useState } from "react";
import { Alert, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { Button } from "@/components/Button";
import { ProgressBar } from "@/components/ProgressBar";
import { ErrorView } from "@/components/ErrorView";
import { Sheet } from "@/components/Sheet";
import { SkeletonCard, SkeletonBlock } from "@/components/Skeleton";
import { toast } from "@/components/Toast";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { fontFamily } from "@/theme/fonts";
import {
  getGoal, contributeToGoal, deleteGoal,
} from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import { formatCurrency, formatDate } from "@/util/format";
import { successHaptic } from "@/util/haptics";

export default function GoalDetailScreen() {
  const { id }  = useLocalSearchParams<{ id: string }>();
  const router  = useRouter();
  const qc      = useQueryClient();

  const query = useQuery({
    queryKey: qk.goal(id ?? ""),
    queryFn:  () => getGoal(id!),
    enabled:  !!id,
  });

  const [sheetOpen, setSheetOpen] = useState(false);
  const [amount,    setAmount]    = useState("");
  const [note,      setNote]      = useState("");

  const contributeMut = useMutation({
    mutationFn: () => contributeToGoal(id!, Math.round(parseFloat(amount || "0") * 100), note || undefined),
    onSuccess: () => {
      successHaptic();
      toast.success("Contribution added");
      qc.invalidateQueries({ queryKey: qk.goal(id!) });
      qc.invalidateQueries({ queryKey: qk.goals });
      setSheetOpen(false);
      setAmount(""); setNote("");
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't add contribution"),
  });

  const deleteMut = useMutation({
    mutationFn: () => deleteGoal(id!),
    onSuccess: () => {
      toast.success("Goal deleted");
      qc.invalidateQueries({ queryKey: qk.goals });
      router.back();
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't delete"),
  });

  if (query.isError) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Goal" }} />
        <View style={styles.errorWrap}>
          <ErrorView message={query.error?.message ?? "Couldn't load goal"} onRetry={() => query.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  if (query.isLoading || !query.data) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Goal" }} />
        <View style={styles.content}>
          <SkeletonBlock width="60%" height={26} />
          <View style={{ height: 8 }} />
          <SkeletonBlock width="40%" height={36} />
          <View style={{ height: 16 }} />
          <SkeletonCard lines={3} />
        </View>
      </ScreenContainer>
    );
  }

  const g = query.data;
  const pct = g.targetAmount > 0 ? g.currentAmount / g.targetAmount : 0;
  const remain = Math.max(0, g.targetAmount - g.currentAmount);
  const done = g.status === "completed";
  const linked = !!g.accountId;

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: g.title }} />
      <ScrollView contentContainerStyle={styles.content}>
        <Card variant="tint" style={styles.hero}>
          <View style={styles.heroEmoji}>
            <Text style={{ fontSize: 34 }}>{g.emoji ?? "🎯"}</Text>
          </View>
          <Text style={[typography.h2, { color: colors.text.primary, textAlign: "center", marginTop: 12 }]}>
            {g.title}
          </Text>
          <Text style={[typography.display, styles.amount]}>
            {formatCurrency(g.currentAmount)}
          </Text>
          <Text style={[typography.caption, { color: colors.text.secondary, textAlign: "center", marginTop: 2 }]}>
            of {formatCurrency(g.targetAmount)} · {Math.round(pct * 100)}%
          </Text>

          <View style={{ marginTop: 16, width: "100%" }}>
            <ProgressBar value={pct} color={done ? colors.state.success : g.color || colors.brand.green} height={12} />
          </View>
        </Card>

        <Card>
          <Row label="Status"        value={done ? "Completed 🎉" : "Active"} />
          <Row label="To Go"         value={formatCurrency(remain)} divider />
          {g.targetDate ? <Row label="Target Date" value={formatDate(g.targetDate)} divider /> : null}
          <Row label="Shared with Household" value={g.isFamilyVisible ? "Yes" : "No"} divider />
          {linked ? <Row label="Tracking" value="Auto from linked account" divider /> : null}
        </Card>

        {linked ? (
          <Card>
            <View style={{ padding: 14 }}>
              <Text style={[typography.caption, { color: colors.text.muted }]}>
                This goal tracks a linked account&apos;s balance automatically. Move money into
                that account and progress updates on the next sync — no manual contributions.
              </Text>
            </View>
          </Card>
        ) : !done ? (
          <Button label="Add a Contribution" onPress={() => setSheetOpen(true)} testID="goal-contribute" />
        ) : null}
        <Button
          label="Edit Goal"
          variant="secondary"
          onPress={() => router.push({ pathname: "/(app)/goals/[id]/edit", params: { id: g.id } })}
          testID="goal-edit"
        />
        <Button
          label="Delete Goal"
          variant="ghost"
          loading={deleteMut.isPending}
          onPress={() => Alert.alert("Delete this goal?", "Contributions are kept in your history but the goal disappears.", [
            { text: "Cancel", style: "cancel" },
            { text: "Delete", style: "destructive", onPress: () => deleteMut.mutate() },
          ])}
          testID="goal-delete"
        />
      </ScrollView>

      <Sheet visible={sheetOpen} onClose={() => setSheetOpen(false)}>
        <Text style={[typography.h2, { color: colors.text.primary, marginBottom: 16 }]}>Add Contribution</Text>
        <Text style={styles.label}>Amount</Text>
        <TextInput
          testID="goal-contribute-amount"
          style={styles.input}
          keyboardType="decimal-pad"
          value={amount}
          onChangeText={(s) => setAmount(s.replace(/[^\d.]/g, ""))}
          placeholder="50.00"
          placeholderTextColor={colors.text.muted}
        />
        <View style={{ height: 12 }} />
        <Text style={styles.label}>Note (optional)</Text>
        <TextInput
          style={styles.input}
          value={note}
          onChangeText={setNote}
          placeholder="Bonus from work"
          placeholderTextColor={colors.text.muted}
          maxLength={120}
        />
        <View style={{ height: 16 }} />
        <Button
          label="Save"
          loading={contributeMut.isPending}
          disabled={!/^\d+(\.\d{1,2})?$/.test(amount) || parseFloat(amount) <= 0}
          onPress={() => contributeMut.mutate()}
          testID="goal-contribute-save"
        />
      </Sheet>
    </ScreenContainer>
  );
}

function Row({ label, value, divider }: { label: string; value: string; divider?: boolean }) {
  return (
    <View style={[styles.row, divider && styles.rowDivider]}>
      <Text style={[typography.body, { color: colors.text.secondary }]}>{label}</Text>
      <Text style={[typography.bodyEmphasised, { color: colors.text.primary }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content:    { padding: 16, gap: 16 },
  hero:       { padding: 20, alignItems: "center" },
  heroEmoji:  { width: 64, height: 64, borderRadius: 32, backgroundColor: colors.surface.card, alignItems: "center", justifyContent: "center" },
  amount:     { color: colors.brand.black, textAlign: "center", marginTop: 10, fontVariant: ["tabular-nums"] },
  row:        { padding: 14, flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  rowDivider: { borderTopWidth: 1, borderTopColor: colors.surface.divider },
  label:      { ...typography.overline, color: colors.text.muted, marginBottom: 6 },
  input: {
    height: 50, paddingHorizontal: 14, borderRadius: 12,
    backgroundColor: colors.surface.subtle, color: colors.text.primary,
    borderWidth: 1, borderColor: colors.surface.border,
    fontSize: 16, fontFamily: fontFamily.regular,
  },
  errorWrap:  { flex: 1, justifyContent: "center" },
});
