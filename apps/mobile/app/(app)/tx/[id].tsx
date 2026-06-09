/**
 * Transaction detail. Shows the full row + a "Change category" button
 * that opens the category picker, and inline editing for notes.
 *
 * Manual transactions can be deleted; Plaid-synced rows cannot (the
 * server enforces this via `is_manual = 1` in DELETE — we hide the
 * button accordingly).
 */

import { useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { Button } from "@/components/Button";
import { ErrorView } from "@/components/ErrorView";
import { CategorySheet } from "@/components/CategorySheet";
import { MerchantAvatar } from "@/components/MerchantAvatar";
import { SkeletonCard, SkeletonBlock } from "@/components/Skeleton";
import { toast } from "@/components/Toast";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { fontFamily } from "@/theme/fonts";
import {
  getTransaction, updateTransactionCategory,
  updateTransactionNote, deleteTransaction,
} from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import { useCategories } from "@/hooks/useCategories";
import { useAccounts } from "@/hooks/useAccounts";
import { formatCurrency, formatDate } from "@/util/format";
import { successHaptic } from "@/util/haptics";

export default function TransactionDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const qc     = useQueryClient();

  const txQuery       = useQuery({
    queryKey: qk.transactions.detail(id ?? ""),
    queryFn:  () => getTransaction(id!),
    enabled:  !!id,
  });
  const { data: categories } = useCategories();
  const { data: accounts }   = useAccounts();

  const [catSheetOpen, setCatSheetOpen] = useState(false);
  const [noteDraft,    setNoteDraft]    = useState<string | null>(null);

  // Optimistic update: flip the category in cache immediately so the
  // row + sheet snap. Roll back to the previous value on error.
  const setCategoryMut = useMutation({
    mutationFn: (categoryId: string | null) => updateTransactionCategory(id!, categoryId),
    onMutate: async (categoryId) => {
      await qc.cancelQueries({ queryKey: qk.transactions.detail(id!) });
      const previous = qc.getQueryData<typeof txQuery.data>(qk.transactions.detail(id!));
      if (previous) {
        qc.setQueryData(qk.transactions.detail(id!), { ...previous, categoryId });
      }
      return { previous };
    },
    onError: (e: Error, _v, ctx) => {
      if (ctx?.previous) qc.setQueryData(qk.transactions.detail(id!), ctx.previous);
      toast.error(e.message ?? "Couldn't update category");
    },
    onSuccess: () => { successHaptic(); toast.success("Category updated"); },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: qk.transactions.detail(id!) });
      qc.invalidateQueries({ queryKey: ["transactions"] });
    },
  });

  const setNoteMut = useMutation({
    mutationFn: (notes: string) => updateTransactionNote(id!, notes),
    onSuccess: () => {
      successHaptic();
      toast.success("Note saved");
      qc.invalidateQueries({ queryKey: qk.transactions.detail(id!) });
      setNoteDraft(null);
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't save note"),
  });

  const deleteMut = useMutation({
    mutationFn: () => deleteTransaction(id!),
    onSuccess: () => {
      toast.success("Transaction deleted");
      qc.invalidateQueries({ queryKey: ["transactions"] });
      router.back();
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't delete"),
  });

  if (txQuery.isError) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Transaction" }} />
        <View style={styles.errorWrap}>
          <ErrorView message={txQuery.error?.message ?? "Couldn't load transaction"} onRetry={() => txQuery.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  if (txQuery.isLoading || !txQuery.data) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Transaction" }} />
        <View style={styles.content}>
          <SkeletonCard lines={2} />
          <SkeletonCard lines={3} />
          <SkeletonBlock width="40%" height={14} />
        </View>
      </ScreenContainer>
    );
  }

  const tx       = txQuery.data;
  const isIncome = tx.amountCents < 0;
  const display  = Math.abs(tx.amountCents);
  const category = (categories ?? []).find((c) => c.id === tx.categoryId);
  const account  = (accounts ?? []).find((a) => a.id === tx.accountId);
  const isManual = account?.isManual === true;

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "Transaction" }} />
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={{ flex: 1 }}
      >
        <ScrollView contentContainerStyle={styles.content}>
          <Card variant="tint" style={styles.hero}>
            <MerchantAvatar logoUrl={tx.logoUrl} name={tx.merchantName ?? tx.name} size={52} />
            <Text style={[typography.h2, { color: colors.text.primary, marginTop: 12, textAlign: "center" }]} numberOfLines={2}>
              {tx.merchantName ?? tx.name}
            </Text>
            <Text style={[typography.display, styles.amount, isIncome && { color: colors.state.success }]}>
              {isIncome ? "+" : ""}{formatCurrency(display)}
            </Text>
            <View style={styles.metaRow}>
              <Text style={[typography.caption, styles.meta]}>{formatDate(tx.date)}</Text>
              {tx.pending ? <View style={styles.pendingPill}><Text style={styles.pendingText}>Pending</Text></View> : null}
            </View>
          </Card>

          <Card style={styles.card}>
            <Text style={styles.label}>Category</Text>
            <View style={styles.rowInline}>
              <Text style={[typography.bodyEmphasised, { color: colors.text.primary, flex: 1 }]}>
                {category ? `${category.icon ?? "•"}  ${category.name}` : "Uncategorized"}
              </Text>
              <Button
                label="Change"
                variant="secondary"
                onPress={() => setCatSheetOpen(true)}
                testID="tx-detail-change-category"
              />
            </View>
          </Card>

          <Card style={styles.card}>
            <Text style={styles.label}>Account</Text>
            <Text style={[typography.body, { color: colors.text.primary }]}>
              {account?.name ?? "—"}{account?.mask ? ` ••${account.mask}` : ""}
            </Text>
          </Card>

          <Card style={styles.card}>
            <Text style={styles.label}>Note</Text>
            <TextInput
              testID="tx-detail-note"
              style={styles.noteInput}
              multiline
              placeholder="Add a note…"
              placeholderTextColor={colors.text.muted}
              value={noteDraft ?? tx.notes ?? ""}
              onChangeText={setNoteDraft}
              maxLength={500}
            />
            {noteDraft !== null && noteDraft !== (tx.notes ?? "") ? (
              <View style={{ marginTop: 12 }}>
                <Button
                  label="Save Note"
                  loading={setNoteMut.isPending}
                  onPress={() => setNoteMut.mutate(noteDraft)}
                  testID="tx-detail-save-note"
                />
              </View>
            ) : null}
          </Card>

          {isManual ? (
            <Button
              label="Delete Transaction"
              variant="destructive"
              icon="trash-outline"
              testID="tx-detail-delete"
              loading={deleteMut.isPending}
              onPress={() => {
                Alert.alert(
                  "Delete this transaction?",
                  "This cannot be undone.",
                  [
                    { text: "Cancel", style: "cancel" },
                    { text: "Delete", style: "destructive", onPress: () => deleteMut.mutate() },
                  ],
                );
              }}
            />
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>

      <CategorySheet
        visible={catSheetOpen}
        onClose={() => setCatSheetOpen(false)}
        onSelect={(catId) => setCategoryMut.mutate(catId)}
        selectedId={tx.categoryId}
      />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  content:    { paddingVertical: 16, gap: 16 },
  hero:       { padding: 20, alignItems: "center" },
  amount:     { color: colors.brand.black, marginTop: 4, fontVariant: ["tabular-nums"] },
  metaRow:    { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 8 },
  meta:       { color: colors.text.secondary },
  pendingPill:{ backgroundColor: colors.state.warnLight, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 },
  pendingText:{ ...typography.caption, color: colors.brand.gold, fontFamily: fontFamily.semibold },
  card:       { padding: 16 },
  label:      { ...typography.overline, color: colors.text.muted, marginBottom: 6 },
  rowInline:  { flexDirection: "row", alignItems: "center", gap: 12 },
  noteInput:  {
    minHeight: 80, padding: 12, borderRadius: 12,
    backgroundColor: colors.surface.subtle, color: colors.text.primary,
    borderWidth: 1, borderColor: colors.surface.border,
    textAlignVertical: "top", fontSize: 15, fontFamily: fontFamily.regular,
  },
  errorWrap:  { flex: 1, justifyContent: "center" },
});
