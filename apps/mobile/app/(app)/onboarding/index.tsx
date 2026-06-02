/**
 * Onboarding — 3-step intro for new users. Mounted by RouteGuard when
 * boot returns profile.onboardingCompletedAt === null.
 *
 *   1. Welcome + benefits
 *   2. Quick profile (name, household, income)
 *   3. Connect a bank or skip
 */

import { useState } from "react";
import {
  KeyboardAvoidingView, Platform, ScrollView, StyleSheet,
  Text, TextInput, View,
} from "react-native";
import { Stack, useRouter } from "expo-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { Button } from "@/components/Button";
import { ProgressBar } from "@/components/ProgressBar";
import { PlaidLinkLauncher } from "@/plaid/PlaidLinkLauncher";
import { toast } from "@/components/Toast";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { fontFamily } from "@/theme/fonts";
import { updateProfile } from "@/api/endpoints";
import { api } from "@/api/client";
import { qk } from "@/api/queryClient";
import { successHaptic } from "@/util/haptics";

type Step = 0 | 1 | 2;

export default function OnboardingScreen() {
  const router = useRouter();
  const qc     = useQueryClient();
  const [step, setStep] = useState<Step>(0);

  // Step 1 fields
  const [name, setName] = useState("");
  const [household, setHousehold] = useState("");
  const [income, setIncome] = useState("");

  const saveProfile = useMutation({
    mutationFn: () => updateProfile({
      fullName:           name.trim() || undefined,
      householdSize:      household ? parseInt(household, 10) : undefined,
      monthlyIncomeCents: income    ? Math.round(parseFloat(income) * 100) : undefined,
    }),
    onError: (e: Error) => toast.error(e.message ?? "Couldn't save profile"),
  });

  const finishMut = useMutation({
    mutationFn: () => api("/api/onboarding/complete", { method: "POST" }),
    onSuccess: () => {
      successHaptic();
      qc.invalidateQueries({ queryKey: qk.boot });
      qc.invalidateQueries({ queryKey: qk.profile });
      router.replace("/(app)");
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't finish setup"),
  });

  const progress = (step + 1) / 3;

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.progressWrap}>
        <ProgressBar value={progress} height={4} testID="onboarding-progress" />
      </View>

      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={styles.content}>
          {step === 0 ? (
            <Welcome onNext={() => setStep(1)} />
          ) : step === 1 ? (
            <Profile
              name={name} setName={setName}
              household={household} setHousehold={setHousehold}
              income={income} setIncome={setIncome}
              saving={saveProfile.isPending}
              onNext={async () => {
                if (name || household || income) {
                  await saveProfile.mutateAsync().catch(() => {});
                }
                setStep(2);
              }}
              onBack={() => setStep(0)}
            />
          ) : (
            <Connect
              onSkip={() => finishMut.mutate()}
              onConnected={() => finishMut.mutate()}
              finishing={finishMut.isPending}
              onBack={() => setStep(1)}
            />
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </ScreenContainer>
  );
}

function Welcome({ onNext }: { onNext: () => void }) {
  return (
    <View style={{ gap: 16 }}>
      <Text style={[typography.display, { color: colors.brand.green }]}>Welcome to Compound</Text>
      <Text style={[typography.body, styles.lead]}>
        We turn everyday dollars into lasting wealth. Three steps to get set up.
      </Text>
      <View style={{ gap: 12, marginTop: 16 }}>
        <Bullet emoji="🔒" title="Bank-grade security" body="Read-only access via Plaid; AES-256 encrypted at rest." />
        <Bullet emoji="📊" title="Auto-categorized"   body="Transactions tag themselves; recurring charges surface in days." />
        <Bullet emoji="🎯" title="Goal-driven"        body="Track savings goals, debts, and budgets in one place." />
      </View>
      <View style={{ marginTop: 12 }}>
        <Button label="Get started" onPress={onNext} testID="onboarding-start" />
      </View>
    </View>
  );
}

function Bullet({ emoji, title, body }: { emoji: string; title: string; body: string }) {
  return (
    <View style={styles.bullet}>
      <View style={styles.bulletChip}><Text style={styles.bulletEmoji}>{emoji}</Text></View>
      <View style={{ flex: 1 }}>
        <Text style={[typography.bodyEmphasised, { color: colors.text.primary }]}>{title}</Text>
        <Text style={[typography.caption, { color: colors.text.secondary, marginTop: 2, lineHeight: 18 }]}>
          {body}
        </Text>
      </View>
    </View>
  );
}

function Profile({
  name, setName, household, setHousehold, income, setIncome,
  saving, onNext, onBack,
}: {
  name: string; setName: (v: string) => void;
  household: string; setHousehold: (v: string) => void;
  income: string; setIncome: (v: string) => void;
  saving: boolean; onNext: () => void; onBack: () => void;
}) {
  return (
    <View style={{ gap: 16 }}>
      <Text style={[typography.h1, { color: colors.brand.green }]}>A bit about you</Text>
      <Text style={[typography.body, styles.lead]}>
        Optional — but knowing your monthly income makes safe-to-spend math much better.
      </Text>

      <Card style={styles.card}>
        <Field label="Your name" value={name} onChange={setName} placeholder="Alex Park" testID="onboarding-name" />
        <Divider />
        <Field label="Household size" value={household} onChange={(v) => setHousehold(v.replace(/\D/g, "").slice(0, 2))} keyboardType="number-pad" placeholder="2" testID="onboarding-household" />
        <Divider />
        <Field label="Monthly income (USD)" value={income} onChange={(v) => setIncome(v.replace(/[^\d.]/g, ""))} keyboardType="decimal-pad" placeholder="6500" testID="onboarding-income" />
      </Card>

      <Button label="Continue" loading={saving} onPress={onNext} testID="onboarding-profile-next" />
      <Button label="Back"     variant="ghost" onPress={onBack} />
    </View>
  );
}

function Connect({ onSkip, onConnected, finishing, onBack }: {
  onSkip: () => void; onConnected: () => void; finishing: boolean; onBack: () => void;
}) {
  return (
    <View style={{ gap: 16 }}>
      <Text style={[typography.h1, { color: colors.brand.green }]}>Connect a bank</Text>
      <Text style={[typography.body, styles.lead]}>
        Plaid pulls in your transactions read-only. You can skip and add accounts manually later.
      </Text>
      <PlaidLinkLauncher
        label="Connect with Plaid"
        testID="onboarding-plaid"
        onConnected={onConnected}
      />
      <Button label="I'll do this later" variant="ghost" loading={finishing} onPress={onSkip} testID="onboarding-skip" />
      <Button label="Back"               variant="ghost" onPress={onBack} />
    </View>
  );
}

function Field({ label, value, onChange, placeholder, keyboardType, testID }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string;
  keyboardType?: "default" | "number-pad" | "decimal-pad"; testID?: string;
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
  progressWrap: { paddingTop: 8 },
  content:      { padding: 16, gap: 16 },
  lead:         { color: colors.text.secondary, lineHeight: 22 },
  card:         { padding: 0 },
  field:        { paddingHorizontal: 16, paddingVertical: 12 },
  input:        { color: colors.text.primary, fontSize: 16, paddingVertical: 4, fontFamily: fontFamily.regular },
  divider:      { height: 1, backgroundColor: colors.surface.divider, marginLeft: 16 },
  bullet:       { flexDirection: "row", gap: 12, alignItems: "center" },
  bulletChip:   { width: 44, height: 44, borderRadius: 12, backgroundColor: colors.brand.greenLight, alignItems: "center", justifyContent: "center" },
  bulletEmoji:  { fontSize: 22 },
});
