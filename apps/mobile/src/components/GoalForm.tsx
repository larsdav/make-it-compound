/**
 * Shared form for new/edit goal. Captures name, target amount, target
 * date (optional), emoji, family-visibility toggle.
 */

import { useState } from "react";
import {
  KeyboardAvoidingView, Platform, Pressable, ScrollView,
  StyleSheet, Switch, Text, TextInput, View,
} from "react-native";
import { Card } from "./Card";
import { Button } from "./Button";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";

export interface GoalFormValues {
  name:             string;
  targetAmount:     string;   // dollars
  targetDate:       string;   // YYYY-MM-DD or ""
  emoji:            string;
  color:            string;
  isFamilyVisible:  boolean;
}

const EMOJI_PRESETS = ["🎯", "🏖️", "🏠", "🚗", "🎓", "💍", "👶", "🎁", "🛟", "💎"];
const COLOR_PRESETS = ["#085041", "#10B981", "#3B82F6", "#8B5CF6", "#EF9F27", "#DC2626"];

interface Props {
  initial?: Partial<GoalFormValues>;
  submitting?: boolean;
  submitLabel?: string;
  onSubmit: (values: GoalFormValues) => void;
}

export function GoalForm({ initial, submitting, submitLabel = "Save", onSubmit }: Props) {
  const [v, setV] = useState<GoalFormValues>({
    name:            initial?.name            ?? "",
    targetAmount:    initial?.targetAmount    ?? "",
    targetDate:      initial?.targetDate      ?? "",
    emoji:           initial?.emoji           ?? "🎯",
    color:           initial?.color           ?? "#085041",
    isFamilyVisible: initial?.isFamilyVisible ?? false,
  });

  const ready = v.name.trim().length > 0 && /^\d*\.?\d{0,2}$/.test(v.targetAmount) && parseFloat(v.targetAmount || "0") > 0;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={styles.content}>
        <Card style={styles.card}>
          <View style={styles.field}>
            <Text style={[typography.caption, styles.label]}>Name *</Text>
            <TextInput
              testID="goal-name"
              style={styles.input}
              value={v.name}
              onChangeText={(s) => setV((p) => ({ ...p, name: s }))}
              placeholder="Emergency fund"
              placeholderTextColor={colors.text.muted}
              maxLength={80}
            />
          </View>
          <Divider />
          <View style={styles.field}>
            <Text style={[typography.caption, styles.label]}>Target *</Text>
            <TextInput
              testID="goal-target"
              style={styles.input}
              value={v.targetAmount}
              onChangeText={(s) => setV((p) => ({ ...p, targetAmount: s.replace(/[^\d.]/g, "") }))}
              keyboardType="decimal-pad"
              placeholder="10000"
              placeholderTextColor={colors.text.muted}
            />
          </View>
          <Divider />
          <View style={styles.field}>
            <Text style={[typography.caption, styles.label]}>Target date (optional)</Text>
            <TextInput
              testID="goal-date"
              style={styles.input}
              value={v.targetDate}
              onChangeText={(s) => setV((p) => ({ ...p, targetDate: s }))}
              placeholder="2026-12-31"
              placeholderTextColor={colors.text.muted}
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>
        </Card>

        <View>
          <Text style={[typography.caption, styles.sectionLabel]}>Emoji</Text>
          <Card style={styles.swatchCard}>
            <View style={styles.swatchRow}>
              {EMOJI_PRESETS.map((e) => (
                <Pressable
                  key={e}
                  onPress={() => setV((p) => ({ ...p, emoji: e }))}
                  style={[styles.emojiSwatch, v.emoji === e && styles.emojiSwatchSelected]}
                  testID={`goal-emoji-${e}`}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: v.emoji === e }}
                  accessibilityLabel={`Emoji ${e}`}
                >
                  <Text style={{ fontSize: 22 }}>{e}</Text>
                </Pressable>
              ))}
            </View>
          </Card>
        </View>

        <View>
          <Text style={[typography.caption, styles.sectionLabel]}>Color</Text>
          <Card style={styles.swatchCard}>
            <View style={styles.swatchRow}>
              {COLOR_PRESETS.map((c) => (
                <Pressable
                  key={c}
                  onPress={() => setV((p) => ({ ...p, color: c }))}
                  style={[styles.colorSwatch, { backgroundColor: c }, v.color === c && styles.colorSwatchSelected]}
                  accessibilityLabel={`Color ${c}`}
                />
              ))}
            </View>
          </Card>
        </View>

        <Card style={styles.card}>
          <View style={[styles.field, styles.fieldRow]}>
            <Text style={[typography.body, { color: colors.text.primary, flex: 1 }]}>Share with household</Text>
            <Switch
              testID="goal-family-toggle"
              value={v.isFamilyVisible}
              onValueChange={(b) => setV((p) => ({ ...p, isFamilyVisible: b }))}
              trackColor={{ false: colors.surface.divider, true: colors.brand.green }}
            />
          </View>
        </Card>

        <Button label={submitLabel} loading={submitting} disabled={!ready} onPress={() => onSubmit(v)} testID="goal-submit" />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Divider() { return <View style={styles.divider} />; }

const styles = StyleSheet.create({
  content:      { padding: 16, gap: 16 },
  card:         { padding: 0 },
  field:        { paddingHorizontal: 16, paddingVertical: 12 },
  fieldRow:     { flexDirection: "row", alignItems: "center" },
  label:        { color: colors.text.muted, marginBottom: 4 },
  input:        { color: colors.text.primary, fontSize: 16, paddingVertical: 4 },
  divider:      { height: 1, backgroundColor: colors.surface.divider, marginLeft: 16 },
  sectionLabel: { color: colors.text.muted, marginBottom: 6, textTransform: "uppercase", letterSpacing: 1, paddingHorizontal: 4 },
  swatchCard:   { padding: 12 },
  swatchRow:    { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  emojiSwatch:  { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 12, borderWidth: 2, borderColor: "transparent" },
  emojiSwatchSelected: { borderColor: colors.brand.green, backgroundColor: colors.brand.greenLight },
  colorSwatch:  { width: 36, height: 36, borderRadius: 18, borderWidth: 3, borderColor: "transparent" },
  colorSwatchSelected: { borderColor: colors.brand.green },
});
