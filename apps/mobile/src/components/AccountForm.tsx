/**
 * Shared form for create + edit account screens. Captures the fields
 * the REST mirrors accept; reused by /accounts/new and /accounts/[id]/edit.
 */

import { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Card } from "./Card";
import { Button } from "./Button";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { fontFamily } from "@/theme/fonts";

export interface AccountFormValues {
  name:              string;
  institutionName:   string;
  mask:              string;
  type:              string;
  subtype:           string;
  currentBalance:    string;
  availableBalance:  string;
}

const TYPE_OPTIONS: Array<{ label: string; type: string; subtype: string }> = [
  { label: "Checking",     type: "depository", subtype: "checking" },
  { label: "Savings",      type: "depository", subtype: "savings" },
  { label: "Credit card",  type: "credit",     subtype: "credit card" },
  { label: "401(k)",       type: "investment", subtype: "401k" },
  { label: "IRA",          type: "investment", subtype: "ira" },
  { label: "Roth IRA",     type: "investment", subtype: "roth" },
  { label: "Brokerage",    type: "investment", subtype: "other" },
  { label: "HSA",          type: "investment", subtype: "hsa" },
  { label: "Loan",         type: "loan",       subtype: "other" },
  { label: "Other",        type: "other",      subtype: "other" },
];

interface Props {
  initial?: Partial<AccountFormValues>;
  submitting?: boolean;
  onSubmit: (values: AccountFormValues) => void;
  submitLabel?: string;
}

export function AccountForm({ initial, submitting, onSubmit, submitLabel = "Save" }: Props) {
  const [values, setValues] = useState<AccountFormValues>({
    name:             initial?.name             ?? "",
    institutionName:  initial?.institutionName  ?? "",
    mask:             initial?.mask             ?? "",
    type:             initial?.type             ?? "depository",
    subtype:          initial?.subtype          ?? "checking",
    currentBalance:   initial?.currentBalance   ?? "",
    availableBalance: initial?.availableBalance ?? "",
  });

  const ready = values.name.trim().length > 0
    && /^-?\d*\.?\d{0,2}$/.test(values.currentBalance);

  function set<K extends keyof AccountFormValues>(k: K, v: string) {
    setValues((p) => ({ ...p, [k]: v }));
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={styles.content}>
        <Card style={styles.card}>
          <Field label="Name *"      value={values.name} onChangeText={(v) => set("name", v)} placeholder="My Checking" testID="acct-name" />
          <Divider />
          <Field label="Institution" value={values.institutionName} onChangeText={(v) => set("institutionName", v)} placeholder="Chase" testID="acct-institution" />
          <Divider />
          <Field label="Mask"        value={values.mask} onChangeText={(v) => set("mask", v.replace(/\D/g, "").slice(0, 4))} placeholder="1234" keyboardType="number-pad" testID="acct-mask" />
        </Card>

        <View>
          <Text style={styles.sectionLabel}>Type</Text>
          <Card style={{ paddingVertical: 4 }}>
            {TYPE_OPTIONS.map((opt, idx) => {
              const selected = values.type === opt.type && values.subtype === opt.subtype;
              return (
                <View key={opt.label}>
                  <Field
                    label={opt.label}
                    value=""
                    valueOverride={selected ? "✓" : ""}
                    asButton
                    onChangeText={() => {}}
                    onPress={() => setValues((p) => ({ ...p, type: opt.type, subtype: opt.subtype }))}
                    testID={`acct-type-${opt.subtype}`}
                  />
                  {idx < TYPE_OPTIONS.length - 1 ? <Divider /> : null}
                </View>
              );
            })}
          </Card>
        </View>

        <Card style={styles.card}>
          <Field
            label="Current balance *"
            value={values.currentBalance}
            onChangeText={(v) => set("currentBalance", v.replace(/[^\d.-]/g, ""))}
            keyboardType="decimal-pad"
            placeholder="0.00"
            testID="acct-balance"
          />
          <Divider />
          <Field
            label="Available (optional)"
            value={values.availableBalance}
            onChangeText={(v) => set("availableBalance", v.replace(/[^\d.-]/g, ""))}
            keyboardType="decimal-pad"
            placeholder="0.00"
          />
        </Card>

        <Button
          label={submitLabel}
          loading={submitting}
          disabled={!ready}
          onPress={() => onSubmit(values)}
          testID="acct-submit"
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Field({
  label, value, onChangeText, placeholder, keyboardType, testID,
  asButton, onPress, valueOverride,
}: {
  label: string; value: string; onChangeText: (v: string) => void; placeholder?: string;
  keyboardType?: "default" | "number-pad" | "decimal-pad"; testID?: string;
  asButton?: boolean; onPress?: () => void; valueOverride?: string;
}) {
  if (asButton) {
    return (
      <View style={[styles.field, styles.fieldRow]} >
        <Text style={[typography.body, { color: colors.text.primary, flex: 1 }]}>{label}</Text>
        <Text style={[typography.body, { color: colors.brand.green }]} testID={testID} onPress={onPress}>
          {valueOverride}
        </Text>
        <View
          style={{ position: "absolute", inset: 0 }}
          // Pressable equivalent without import overhead — use overlay
          onTouchEnd={onPress}
          accessibilityRole="button"
        />
      </View>
    );
  }
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        style={styles.input}
        value={value}
        onChangeText={onChangeText}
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

function Divider() {
  return <View style={styles.divider} />;
}

const styles = StyleSheet.create({
  content:      { padding: 16, gap: 16 },
  card:         { padding: 0 },
  field:        { paddingHorizontal: 16, paddingVertical: 12 },
  fieldRow:     { flexDirection: "row", alignItems: "center", position: "relative" },
  fieldLabel:   { ...typography.overline, color: colors.text.muted, marginBottom: 4 },
  input:        { color: colors.text.primary, fontSize: 16, paddingVertical: 4, fontFamily: fontFamily.regular },
  divider:      { height: 1, backgroundColor: colors.surface.divider, marginLeft: 16 },
  sectionLabel: { ...typography.overline, color: colors.text.muted, marginBottom: 6, paddingHorizontal: 4 },
});
