import { useMemo, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { formatCurrency } from "@compound/shared";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Card, CurrencyInput, Input } from "@/components/ui";
import { colors } from "@/constants/colors";

/**
 * Compound-interest projector — the mobile mirror of /app/interest. Pure
 * client-side math (monthly compounding, contributions at month end);
 * no API, no persistence.
 */
export default function CalculatorScreen() {
  const [startCents, setStartCents] = useState<number | null>(1_000_00);
  const [monthlyCents, setMonthlyCents] = useState<number | null>(200_00);
  const [rateText, setRateText] = useState("7");
  const [yearsText, setYearsText] = useState("20");

  const rate = Number.parseFloat(rateText || "0");
  const years = Math.min(Math.max(Number.parseInt(yearsText || "0", 10) || 0, 0), 60);
  const valid = Number.isFinite(rate) && rate >= 0 && rate <= 50 && years > 0;

  const projection = useMemo(() => {
    if (!valid) return [];
    const monthlyRate = rate / 100 / 12;
    let balance = startCents ?? 0;
    const byYear: Array<{ year: number; balanceCents: number; contributedCents: number }> = [];
    let contributed = startCents ?? 0;
    for (let m = 1; m <= years * 12; m++) {
      balance = balance * (1 + monthlyRate) + (monthlyCents ?? 0);
      contributed += monthlyCents ?? 0;
      if (m % 12 === 0) {
        byYear.push({
          year: m / 12,
          balanceCents: Math.round(balance),
          contributedCents: contributed,
        });
      }
    }
    return byYear;
  }, [startCents, monthlyCents, rate, years, valid]);

  const final = projection[projection.length - 1] ?? null;
  const growthCents = final ? final.balanceCents - final.contributedCents : 0;
  const maxBalance = Math.max(1, ...projection.map((p) => p.balanceCents));
  // At most 12 bars — sample evenly across the horizon.
  const step = Math.max(1, Math.ceil(projection.length / 12));
  const bars = projection.filter((p) => p.year % step === 0 || p.year === years);

  return (
    <Screen keyboardAware>
      <Header title="Compound Interest" />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32 }}
        keyboardShouldPersistTaps="handled"
      >
        <Card>
          <CurrencyInput label="Starting Amount" valueCents={startCents} onChangeCents={setStartCents} />
          <View className="mt-3">
            <CurrencyInput
              label="Monthly Contribution"
              valueCents={monthlyCents}
              onChangeCents={setMonthlyCents}
            />
          </View>
          <View className="mt-3 flex-row gap-3">
            <View className="flex-1">
              <Input
                label="Annual Return %"
                value={rateText}
                onChangeText={setRateText}
                inputMode="decimal"
                error={rateText !== "" && !(rate >= 0 && rate <= 50) ? "0–50" : undefined}
              />
            </View>
            <View className="flex-1">
              <Input
                label="Years"
                value={yearsText}
                onChangeText={setYearsText}
                inputMode="numeric"
                error={yearsText !== "" && years === 0 ? "1–60" : undefined}
              />
            </View>
          </View>
        </Card>

        {valid && final ? (
          <>
            <Card style={{ marginTop: 12 }}>
              <View className="items-center py-1">
                <Text className="font-sans text-sm text-muted-foreground">
                  In {years} years you&apos;d have
                </Text>
                <Text className="font-sans text-3xl font-bold" style={{ color: colors.primary }}>
                  {formatCurrency(final.balanceCents, { compact: true })}
                </Text>
                <Text className="mt-1 font-sans text-xs text-muted-foreground">
                  {formatCurrency(final.contributedCents, { compact: true })} contributed +{" "}
                  <Text style={{ color: colors.accent }}>
                    {formatCurrency(growthCents, { compact: true })} growth
                  </Text>
                </Text>
              </View>
            </Card>

            <Card style={{ marginTop: 12 }}>
              <View className="h-[150px] flex-row items-end justify-between gap-1.5">
                {bars.map((p) => {
                  const h = Math.max(4, (p.balanceCents / maxBalance) * 130);
                  const contribH = Math.max(2, (p.contributedCents / maxBalance) * 130);
                  return (
                    <View key={p.year} className="flex-1 items-center">
                      <View className="w-full justify-end overflow-hidden rounded-t-md" style={{ height: h, backgroundColor: colors.accent }}>
                        <View style={{ height: contribH, backgroundColor: colors.primary }} />
                      </View>
                      <Text className="mt-1 font-sans text-[9px] text-muted-foreground">
                        {p.year}y
                      </Text>
                    </View>
                  );
                })}
              </View>
              <View className="mt-3 flex-row justify-center gap-4 border-t border-border pt-2">
                <View className="flex-row items-center gap-1.5">
                  <View className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: colors.primary }} />
                  <Text className="font-sans text-xs text-muted-foreground">Contributions</Text>
                </View>
                <View className="flex-row items-center gap-1.5">
                  <View className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: colors.accent }} />
                  <Text className="font-sans text-xs text-muted-foreground">Growth</Text>
                </View>
              </View>
            </Card>
            <Text className="mt-3 text-center font-sans text-xs text-muted-foreground">
              Hypothetical projection with monthly compounding — not investment advice.
            </Text>
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
