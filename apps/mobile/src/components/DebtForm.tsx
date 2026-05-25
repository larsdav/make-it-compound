/**
 * Shared form for new/edit debt. Captures: name, balance, APR, minimum,
 * lender, type. APR is stored as basis points server-side.
 */

import { useState } from "react";
import {
  KeyboardAvoidingView, Platform, Pressable, ScrollView,
  StyleSheet, Text, TextInput, View,
} from "react-native";
import { Card } from "./Card";
import { Button } from "./Button";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";

export interface DebtFormValues {
  name:           string;
  balance:        string;   // dollars
  apr:            string;   // % (e.g. "5.5")
  minimumPayment: string;   // dollars
  lender:         string;
  type:           string;   // credit_card | personal | student | auto | mortgage | other
  payoffStrategy: "avalanche" | "snowball" | "custom";
}

const DEBT_TYPES = [
  { key: "credit_card", label: "Credit card" },
  { key: "student",     label: "Student loan" },
  { key: "auto",        label: "Auto loan" },
  { key: "mortgage",    label: "Mortgage" },
  { key: "personal",    label: "Personal loan" },
  { key: "other",       label: "Other" },
];

interface Props {
  initial?: Partial<DebtFormValues>;
  submitting?: boolean;
  submitLabel?: string;
  onSubmit: (v: DebtFormValues) => void;
}

export function DebtForm({ initial, submitting, submitLabel = "Save", onSubmit }: Props) {
  const [v, setV] = useState<DebtFormValues>({
    name:           initial?.name           ?? "",
    balance:        initial?.balance        ?? "",
    apr:            initial?.apr            ?? "",
    minimumPayment: initial?.minimumPayment ?? "",
    lender:         initial?.lender         ?? "",
    type:           initial?.type           ?? "credit_card",
    payoffStrategy: initial?.payoffStrategy ?? "avalanche",
  });

  const ready = v.name.trim().length > 0
    && /^\d*\.?\d{0,2}$/.test(v.balance) && parseFloat(v.balance || "0") > 0
    && /^\d*\.?\d{0,2}$/.test(v.apr);

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={styles.content}>
        <Card style={styles.card}>
          <Field label="Name *" value={v.name} onChange={(s) => setV((p) => ({ ...p, name: s }))} placeholder="Chase Sapphire" testID="debt-name" />
          <Divider />
          <Field label="Lender" value={v.lender} onChange={(s) => setV((p) => ({ ...p, lender: s }))} placeholder="Chase" />
          <Divider />
          <Field label="Balance *" value={v.balance} onChange={(s) => setV((p) => ({ ...p, balance: s.replace(/[^\d.]/g, "") }))} keyboardType="decimal-pad" placeholder="5000.00" testID="debt-balance" />
          <Divider />
          <Field label="APR (%) *" value={v.apr} onChange={(s) => setV((p) => ({ ...p, apr: s.replace(/[^\d.]/g, "") }))} keyboardType="decimal-pad" placeholder="22.99" testID="debt-apr" />
          <Divider />
          <Field label="Minimum payment" value={v.minimumPayment} onChange={(s) => setV((p) => ({ ...p, minimumPayment: s.replace(/[^\d.]/g, "") }))} keyboardType="decimal-pad" placeholder="100.00" />
        </Card>

        <View>
          <Text style={[typography.caption, styles.sectionLabel]}>Type</Text>
          <Card style={styles.card}>
            {DEBT_TYPES.map((t, idx) => (
              <Pressable
                key={t.key}
                onPress={() => setV((p) => ({ ...p, type: t.key }))}
                style={[styles.typeRow, idx > 0 && styles.divider]}
                testID={`debt-type-${t.key}`}
                accessibilityRole="radio"
                accessibilityState={{ selected: v.type === t.key }}
                accessibilityLabel={t.label}
              >
                <Text style={[typography.body, { color: colors.text.primary, flex: 1 }]}>{t.label}</Text>
                {v.type === t.key ? <Text style={styles.check}>✓</Text> : null}
              </Pressable>
            ))}
          </Card>
        </View>

        <Button label={submitLabel} loading={submitting} disabled={!ready} onPress={() => onSubmit(v)} testID="debt-submit" />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Field({ label, value, onChange, placeholder, keyboardType, testID }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string;
  keyboardType?: "default" | "decimal-pad" | "number-pad"; testID?: string;
}) {
  return (
    <View style={styles.field}>
      <Text style={[typography.caption, styles.label]}>{label}</Text>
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
  content:      { padding: 16, gap: 16 },
  card:         { padding: 0 },
  field:        { paddingHorizontal: 16, paddingVertical: 12 },
  label:        { color: colors.text.muted, marginBottom: 4 },
  input:        { color: colors.text.primary, fontSize: 16, paddingVertical: 4 },
  divider:      { height: 1, backgroundColor: colors.surface.divider, marginLeft: 16 },
  sectionLabel: { color: colors.text.muted, marginBottom: 6, textTransform: "uppercase", letterSpacing: 1, paddingHorizontal: 4 },
  typeRow:      { padding: 16, flexDirection: "row", alignItems: "center" },
  check:        { color: colors.brand.green, fontSize: 20 },
});
