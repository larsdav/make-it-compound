/**
 * Manual transaction entry — date, name, amount, account, category,
 * income/expense, optional note. POSTs /api/transactions; new row is
 * marked is_manual=1 server-side so Plaid sync can't overwrite it.
 */

import { useState } from "react";
import {
  KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet,
  Switch, Text, TextInput, View,
} from "react-native";
import { Stack, useRouter } from "expo-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { Button } from "@/components/Button";
import { CategorySheet } from "@/components/CategorySheet";
import { Sheet } from "@/components/Sheet";
import { ListRow } from "@/components/ListRow";
import { toast } from "@/components/Toast";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { fontFamily } from "@/theme/fonts";
import { createTransaction } from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import { useAccounts } from "@/hooks/useAccounts";
import { useCategories } from "@/hooks/useCategories";
import { successHaptic } from "@/util/haptics";

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function NewTransactionScreen() {
  const router = useRouter();
  const qc     = useQueryClient();
  const { data: accounts }   = useAccounts();
  const { data: categories } = useCategories();

  const [date,       setDate]     = useState(todayIso());
  const [name,       setName]     = useState("");
  const [amount,     setAmount]   = useState("");
  const [isIncome,   setIsIncome] = useState(false);
  const [accountId,  setAccountId]  = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [notes,      setNotes]    = useState("");

  const [acctOpen, setAcctOpen] = useState(false);
  const [catOpen,  setCatOpen]  = useState(false);

  const mut = useMutation({
    mutationFn: () => createTransaction({
      date, name, amount, accountId: accountId!,
      categoryId, notes, isIncome,
    }),
    onSuccess: () => {
      successHaptic();
      toast.success("Transaction added");
      qc.invalidateQueries({ queryKey: ["transactions"] });
      router.back();
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't add transaction"),
  });

  const ready =
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    name.trim().length > 0 &&
    /^\d+(\.\d{1,2})?$/.test(amount) && parseFloat(amount) > 0 &&
    !!accountId;

  const selectedAccount  = (accounts ?? []).find((a) => a.id === accountId);
  const selectedCategory = (categories ?? []).find((c) => c.id === categoryId);

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "Add Transaction" }} />
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={styles.content}>
          <Card style={styles.card}>
            <Field label="Date *"   value={date}   onChange={setDate}   placeholder="2026-05-20" testID="tx-new-date" />
            <Divider />
            <Field label="Name *"   value={name}   onChange={setName}   placeholder="Coffee" testID="tx-new-name" />
            <Divider />
            <Field label="Amount *" value={amount} onChange={(v) => setAmount(v.replace(/[^\d.]/g, ""))} keyboardType="decimal-pad" placeholder="4.50" testID="tx-new-amount" />
          </Card>

          <Card style={styles.card}>
            <View style={[styles.field, styles.fieldRow]}>
              <Text style={[typography.body, { color: colors.text.primary, flex: 1 }]}>This is income</Text>
              <Switch
                testID="tx-new-income"
                value={isIncome}
                onValueChange={setIsIncome}
                trackColor={{ false: colors.surface.divider, true: colors.brand.green }}
              />
            </View>
          </Card>

          <Card style={{ padding: 0 }}>
            <ListRow
              title="Account *"
              subtitle={selectedAccount?.name ?? "Choose an account"}
              onPress={() => setAcctOpen(true)}
              chevron
              testID="tx-new-account"
            />
            <ListRow
              title="Category"
              subtitle={selectedCategory ? `${selectedCategory.icon ?? "•"} ${selectedCategory.name}` : "Uncategorized"}
              onPress={() => setCatOpen(true)}
              chevron
              divider
              testID="tx-new-category"
            />
          </Card>

          <Card style={styles.card}>
            <View style={styles.field}>
              <Text style={[typography.overline, { color: colors.text.muted, marginBottom: 4 }]}>Note (optional)</Text>
              <TextInput
                testID="tx-new-note"
                style={styles.noteInput}
                multiline
                value={notes}
                onChangeText={setNotes}
                placeholder="Anything to remember about this"
                placeholderTextColor={colors.text.muted}
                maxLength={500}
              />
            </View>
          </Card>

          <Button
            label="Save"
            disabled={!ready}
            loading={mut.isPending}
            onPress={() => mut.mutate()}
            testID="tx-new-save"
          />
        </ScrollView>
      </KeyboardAvoidingView>

      <Sheet visible={acctOpen} onClose={() => setAcctOpen(false)}>
        <Text style={[typography.h2, { color: colors.brand.green, marginBottom: 12 }]}>Choose Account</Text>
        {(accounts ?? []).map((a) => (
          <Pressable
            key={a.id}
            testID={`tx-new-account-${a.id}`}
            onPress={() => { setAccountId(a.id); setAcctOpen(false); }}
            style={({ pressed }) => [styles.acctRow, pressed && { backgroundColor: colors.brand.greenLight, borderRadius: 8 }]}
            accessibilityRole="button"
          >
            <Text style={[typography.body, { color: colors.text.primary, flex: 1 }]}>{a.name}</Text>
            {accountId === a.id ? <Text style={{ color: colors.brand.green, fontSize: 18 }}>✓</Text> : null}
          </Pressable>
        ))}
      </Sheet>

      <CategorySheet
        visible={catOpen}
        onClose={() => setCatOpen(false)}
        onSelect={setCategoryId}
        selectedId={categoryId}
      />
    </ScreenContainer>
  );
}

function Field({ label, value, onChange, placeholder, keyboardType, testID }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string;
  keyboardType?: "default" | "decimal-pad" | "number-pad"; testID?: string;
}) {
  return (
    <View style={styles.field}>
      <Text style={[typography.overline, { color: colors.text.muted, marginBottom: 4 }]}>{label}</Text>
      <TextInput
        style={styles.input}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.text.muted}
        keyboardType={keyboardType}
        autoCapitalize={keyboardType ? "none" : "words"}
        autoCorrect={false}
        testID={testID}
      />
    </View>
  );
}

function Divider() { return <View style={styles.divider} />; }

const styles = StyleSheet.create({
  content:   { padding: 16, gap: 16 },
  card:      { padding: 0 },
  field:     { paddingHorizontal: 16, paddingVertical: 12 },
  fieldRow:  { flexDirection: "row", alignItems: "center" },
  input:     { color: colors.text.primary, fontSize: 16, paddingVertical: 4, fontFamily: fontFamily.regular },
  divider:   { height: 1, backgroundColor: colors.surface.divider, marginLeft: 16 },
  noteInput: { color: colors.text.primary, fontSize: 15, minHeight: 60, textAlignVertical: "top", fontFamily: fontFamily.regular },
  acctRow:   { padding: 12, flexDirection: "row", alignItems: "center" },
});
