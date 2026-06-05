/**
 * Monthly Reports — mirrors the web /app/reports page. Lists the user's
 * monthly snapshots (newest first); tapping a card expands the full report
 * (categories, goals, win, coach insight, next month) fetched on demand.
 * When a rendered PDF exists, a Download button shares it via the system
 * share sheet.
 *
 * Read-only; the server does the heavy lifting in /api/reports/monthly*.
 */

import { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View, Pressable } from "react-native";
import { Stack } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { ErrorView } from "@/components/ErrorView";
import { SkeletonCard } from "@/components/Skeleton";
import { toast } from "@/components/Toast";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { getMonthlyReports, getMonthlyReport, downloadMonthlyReportPdf } from "@/api/endpoints";
import { shareBase64File } from "@/util/exportShare";
import { formatCurrency } from "@/util/format";
import type { MonthlyReport, MonthlyReportListItem } from "@/api/types";

function healthColor(score: number | null): string {
  if (score === null) return colors.text.muted;
  if (score >= 80) return colors.state.success;
  if (score >= 60) return colors.brand.gold;
  return colors.state.error;
}

export default function ReportsScreen() {
  const query = useQuery({
    queryKey: ["monthly-reports"],
    queryFn:  () => getMonthlyReports(),
  });

  if (query.isError) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Monthly Reports" }} />
        <View style={{ padding: 16 }}>
          <ErrorView message={query.error?.message ?? "Couldn't load reports."} onRetry={() => query.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  const reports = query.data?.reports ?? [];

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "Monthly Reports" }} />

      {query.isLoading ? (
        <View style={{ padding: 16, gap: 16 }}>
          <SkeletonCard lines={3} />
          <SkeletonCard lines={3} />
        </View>
      ) : reports.length === 0 ? (
        <EmptyState
          icon="calendar-outline"
          title="No reports yet"
          body="Your first monthly report lands on the 1st of next month."
        />
      ) : (
        <ScrollView
          contentContainerStyle={styles.content}
          refreshControl={
            <RefreshControl refreshing={query.isRefetching} onRefresh={() => query.refetch()} tintColor={colors.brand.green} />
          }
        >
          {reports.map((r) => (
            <ReportCard key={r.month} item={r} />
          ))}
        </ScrollView>
      )}
    </ScreenContainer>
  );
}

function ReportCard({ item }: { item: MonthlyReportListItem }) {
  const [expanded, setExpanded]     = useState(false);
  const [downloading, setDownloading] = useState(false);

  const detail = useQuery({
    queryKey: ["monthly-report", item.month],
    queryFn:  () => getMonthlyReport(item.month),
    enabled:  expanded,
  });

  async function download() {
    if (downloading) return;
    setDownloading(true);
    try {
      const base64 = await downloadMonthlyReportPdf(item.month);
      await shareBase64File(base64, `make-it-compound-${item.month}.pdf`, "application/pdf");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't download the PDF");
    } finally {
      setDownloading(false);
    }
  }

  const full = detail.data;

  return (
    <Card style={styles.card}>
      <Pressable onPress={() => setExpanded((v) => !v)} accessibilityRole="button" accessibilityState={{ expanded }}>
        <View style={styles.cardHead}>
          <View style={{ flex: 1, paddingRight: 12 }}>
            <Text style={[typography.overline, { color: colors.brand.green }]}>{item.label}</Text>
            <Text style={[typography.bodyEmphasised, { color: colors.text.primary, marginTop: 2 }]} numberOfLines={2}>
              {item.headline}
            </Text>
            <View style={styles.statsRow}>
              <Stat label="Income" value={formatCurrency(item.totalIncomeCents)} color={colors.text.primary} />
              <Stat label="Spent"  value={formatCurrency(item.totalSpentCents)}  color={colors.state.error} />
              <Stat label="Saved"  value={formatCurrency(item.totalSavedCents)}  color={colors.brand.green} />
            </View>
          </View>
          {item.healthScore !== null ? (
            <View style={{ alignItems: "center" }}>
              <Text style={[typography.h2, { color: healthColor(item.healthScore) }]}>{item.healthScore}</Text>
              <Text style={[typography.caption, { color: colors.text.muted }]}>/ 100</Text>
            </View>
          ) : null}
          <Ionicons name={expanded ? "chevron-up" : "chevron-down"} size={18} color={colors.text.muted} style={{ marginLeft: 6 }} />
        </View>
      </Pressable>

      {expanded ? (
        <View style={styles.detail}>
          {detail.isLoading ? (
            <Text style={[typography.body, { color: colors.text.muted }]}>Loading…</Text>
          ) : full ? (
            <ReportDetail report={full} />
          ) : (
            <Text style={[typography.body, { color: colors.text.muted }]}>Could not load this report.</Text>
          )}

          {item.hasPdf ? (
            <View style={{ marginTop: 16 }}>
              <Button
                label={downloading ? "Preparing PDF…" : "Download PDF"}
                icon="download-outline"
                variant="secondary"
                loading={downloading}
                onPress={download}
                testID={`report-download-${item.month}`}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

function ReportDetail({ report }: { report: MonthlyReport }) {
  return (
    <View style={{ gap: 16 }}>
      {report.topCategories.length > 0 ? (
        <View>
          <Text style={styles.sectionLabel}>Top categories</Text>
          {report.topCategories.map((c) => {
            const over = c.deltaCents > 0;
            return (
              <View key={c.name} style={styles.lineRow}>
                <Text style={[typography.body, { color: colors.text.primary }]}>{c.name}</Text>
                <View style={{ alignItems: "flex-end" }}>
                  <Text style={[typography.bodyEmphasised, { color: colors.text.primary }]}>{formatCurrency(c.spentCents)}</Text>
                  <Text style={[typography.caption, { color: colors.text.muted }]}>
                    {over ? `${formatCurrency(c.deltaCents)} over` : `${formatCurrency(-c.deltaCents)} under`} budget
                  </Text>
                </View>
              </View>
            );
          })}
        </View>
      ) : null}

      {report.biggestWin ? (
        <View style={styles.winCard}>
          <Text style={[typography.overline, { color: "#fff", opacity: 0.85 }]}>🎉 Win of the month</Text>
          <Text style={[typography.bodyEmphasised, { color: "#fff", marginTop: 2 }]}>{report.biggestWin.title}</Text>
          <Text style={[typography.body, { color: "#fff", opacity: 0.95, marginTop: 2 }]}>{report.biggestWin.narrative}</Text>
        </View>
      ) : null}

      {report.goalProgress.length > 0 ? (
        <View>
          <Text style={styles.sectionLabel}>Goal progress</Text>
          {report.goalProgress.map((g) => (
            <View key={g.title} style={{ marginBottom: 10 }}>
              <View style={styles.lineRow}>
                <Text style={[typography.body, { color: colors.text.primary }]}>{g.title}</Text>
                <Text style={[typography.bodyEmphasised, { color: colors.brand.green }]}>{g.percent}%</Text>
              </View>
              <View style={styles.barTrack}>
                <View style={[styles.barFill, { width: `${Math.max(0, Math.min(g.percent, 100))}%` }]} />
              </View>
              <Text style={[typography.caption, { color: colors.text.muted, marginTop: 2 }]}>
                {formatCurrency(g.currentCents)} of {formatCurrency(g.targetCents)}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {report.coachInsight ? (
        <View style={styles.insightCard}>
          <Text style={styles.sectionLabel}>Coach insight</Text>
          <Text style={[typography.body, { color: colors.text.primary }]}>{report.coachInsight}</Text>
        </View>
      ) : null}

      <View>
        <Text style={styles.sectionLabel}>Next month</Text>
        <Text style={[typography.body, { color: colors.text.primary }]}>{report.nextMonthPreview}</Text>
      </View>
    </View>
  );
}

function Stat({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <View style={{ marginRight: 14 }}>
      <Text style={[typography.caption, { color: colors.text.muted }]}>{label}</Text>
      <Text style={[typography.bodyEmphasised, { color, fontVariant: ["tabular-nums"] }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content:      { padding: 16, gap: 12 },
  card:         { padding: 16 },
  cardHead:     { flexDirection: "row", alignItems: "flex-start" },
  statsRow:     { flexDirection: "row", flexWrap: "wrap", marginTop: 8 },
  detail:       { marginTop: 14, borderTopWidth: 1, borderTopColor: colors.surface.border, paddingTop: 14 },
  sectionLabel: { ...typography.overline, color: colors.text.muted, marginBottom: 6 },
  lineRow:      { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 4 },
  winCard:      { backgroundColor: colors.brand.green, borderRadius: 12, padding: 14 },
  insightCard:  { backgroundColor: colors.surface.card, borderLeftWidth: 4, borderLeftColor: colors.brand.gold, borderRadius: 8, padding: 12 },
  barTrack:     { height: 7, backgroundColor: colors.surface.border, borderRadius: 4, overflow: "hidden", marginTop: 4 },
  barFill:      { height: 7, backgroundColor: colors.brand.green, borderRadius: 4 },
});
