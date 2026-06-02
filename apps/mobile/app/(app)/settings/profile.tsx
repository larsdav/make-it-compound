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
  return (
    <ProfileForm
      key={`${query.data.fullName ?? ""}|${query.data.householdSize ?? ""}|${query.data.monthlyIncomeCents ?? ""}`}
      data={query.data}
    />
  );
}

function ProfileForm({ data }: { data: ProfileData }) {
  const qc = useQueryClient();
  const [fullName,  setFullName]  = useState(data.fullName ?? "");
  const [household, setHousehold] = useState(data.householdSize ? String(data.householdSize) : "");
  const [income,    setIncome]    = useState(data.monthlyIncomeCents ? (data.monthlyIncomeCents / 100).toFixed(0) : "");

  const mut = useMutation({
    mutationFn: () => updateProfile({
      fullName:           fullName.trim() || undefined,
      householdSize:      household ? parseInt(household, 10) : undefined,
      monthlyIncomeCents: income    ? Math.round(parseFloat(income) * 100) : undefined,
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
            <Field label="Full name" value={fullName} onChange={setFullName} placeholder="Your name" testID="profile-name" />
            <Divider />
            <Field label="Household size" value={household} onChange={(v) => setHousehold(v.replace(/\D/g, "").slice(0, 2))} keyboardType="number-pad" placeholder="2" testID="profile-household" />
            <Divider />
            <Field label="Monthly income (USD)" value={income} onChange={(v) => setIncome(v.replace(/[^\d.]/g, ""))} keyboardType="decimal-pad" placeholder="6500" testID="profile-income" />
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
  field:      { paddingHorizontal: 16, paddingVertical: 12 },
  input:      { color: colors.text.primary, fontSize: 16, paddingVertical: 4, fontFamily: fontFamily.regular },
  divider:    { height: 1, backgroundColor: colors.surface.divider, marginLeft: 16 },
});
