/**
 * Profile editor — name, household size, monthly income. Reads from
 * /api/profile, PATCHes the same.
 */

import { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Stack } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { Button } from "@/components/Button";
import { ErrorView } from "@/components/ErrorView";
import { SkeletonCard } from "@/components/Skeleton";
import { toast } from "@/components/Toast";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { fontFamily } from "@/theme/fonts";
import { getProfile, updateProfile } from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import { successHaptic } from "@/util/haptics";

type ProfileData = Awaited<ReturnType<typeof getProfile>>;

export default function ProfileScreen() {
  const query = useQuery({ queryKey: qk.profile, queryFn: getProfile });

  if (query.isError) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Profile" }} />
        <View style={{ padding: 16 }}>
          <ErrorView message={query.error?.message ?? "Couldn't load"} onRetry={() => query.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  if (query.isLoading || !query.data) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Profile" }} />
        <View style={{ padding: 16 }}><SkeletonCard lines={4} /></View>
      </ScreenContainer>
    );
  }

  // ProfileForm owns its own input state, seeded from server data via
  // useState initialisers. Keying on the server values means a refetch
  // (e.g. after save) remounts the form with fresh initial values — no
  // setState-in-effect needed to sync.
  const d = query.data;
  return (
    <ProfileForm
      key={[d.fullName, d.householdSize, d.monthlyIncomeCents, d.pretax401kCents, d.pretaxMatchCents, d.pretaxHsaCents, d.grossIncomeCents].map((v) => v ?? "").join("|")}
      data={d}
    />
  );
}

/** "" → null (clears the column); "12.34" → 1234 cents. */
function toCents(s: string): number | null {
  return s.trim() ? Math.round(parseFloat(s) * 100) : null;
}
/** cents → editable dollar string (whole dollars; no trailing .00 noise). */
function fromCents(c: number | null): string {
  return c ? (c / 100).toFixed(0) : "";
}
const money = (v: string) => v.replace(/[^\d.]/g, "");

function ProfileForm({ data }: { data: ProfileData }) {
  const qc = useQueryClient();
  const [fullName,  setFullName]  = useState(data.fullName ?? "");
  const [household, setHousehold] = useState(data.householdSize ? String(data.householdSize) : "");
  const [income,    setIncome]    = useState(fromCents(data.monthlyIncomeCents));
  const [k401,      setK401]      = useState(fromCents(data.pretax401kCents));
  const [match,     setMatch]     = useState(fromCents(data.pretaxMatchCents));
  const [hsa,       setHsa]       = useState(fromCents(data.pretaxHsaCents));
  const [gross,     setGross]     = useState(fromCents(data.grossIncomeCents));

  const mut = useMutation({
    mutationFn: () => updateProfile({
      fullName:           fullName.trim() || undefined,
      householdSize:      household ? parseInt(household, 10) : undefined,
      monthlyIncomeCents: income    ? Math.round(parseFloat(income) * 100) : undefined,
      // Pre-tax buckets send null when blank so a user can clear them.
      pretax401kCents:    toCents(k401),
      pretaxMatchCents:   toCents(match),
      pretaxHsaCents:     toCents(hsa),
      grossIncomeCents:   toCents(gross),
    }),
    onSuccess: () => {
      successHaptic();
      toast.success("Profile saved");
      qc.invalidateQueries({ queryKey: qk.profile });
      qc.invalidateQueries({ queryKey: qk.boot });
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't save"),
  });

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "Profile" }} />
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={styles.content}>
          <Card style={styles.card}>
            <Field label="Full Name" value={fullName} onChange={setFullName} placeholder="Your name" testID="profile-name" />
            <Divider />
            <Field label="Household Size" value={household} onChange={(v) => setHousehold(v.replace(/\D/g, "").slice(0, 2))} keyboardType="number-pad" placeholder="2" testID="profile-household" />
            <Divider />
            <Field label="Monthly Take-Home Income (USD)" value={income} onChange={(v) => setIncome(money(v))} keyboardType="decimal-pad" placeholder="6500" testID="profile-income" />
          </Card>

          <Text style={[typography.overline, styles.sectionLabel]}>Complete your paycheck</Text>
          <Text style={[typography.caption, styles.sectionHint]}>
            Grab your latest paystub. These pre-tax amounts never hit your bank account, so we can&apos;t
            see them — adding them reveals your true savings rate. All optional, monthly.
          </Text>
          <Card style={styles.card}>
            <Field label="401(k) / 403(b) (USD)" value={k401} onChange={(v) => setK401(money(v))} keyboardType="decimal-pad" placeholder="600" testID="profile-401k" />
            <Divider />
            <Field label="Employer Match (USD)" value={match} onChange={(v) => setMatch(money(v))} keyboardType="decimal-pad" placeholder="300" testID="profile-match" />
            <Divider />
            <Field label="HSA (USD)" value={hsa} onChange={(v) => setHsa(money(v))} keyboardType="decimal-pad" placeholder="200" testID="profile-hsa" />
            <Divider />
            <Field label="Gross Monthly Income (USD)" value={gross} onChange={(v) => setGross(money(v))} keyboardType="decimal-pad" placeholder="7500" testID="profile-gross" />
          </Card>

          <Button label="Save" loading={mut.isPending} onPress={() => mut.mutate()} testID="profile-save" />
        </ScrollView>
      </KeyboardAvoidingView>
    </ScreenContainer>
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
  content:    { padding: 16, gap: 16 },
  card:       { padding: 0 },
  sectionLabel: { color: colors.text.muted, marginBottom: -8 },
  sectionHint:  { color: colors.text.muted, marginBottom: -4 },
  field:      { paddingHorizontal: 16, paddingVertical: 12 },
  input:      { color: colors.text.primary, fontSize: 16, paddingVertical: 4, fontFamily: fontFamily.regular },
  divider:    { height: 1, backgroundColor: colors.surface.divider, marginLeft: 16 },
});
