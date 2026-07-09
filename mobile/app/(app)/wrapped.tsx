import { RefreshControl, ScrollView, Share, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { api, ApiError } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Button, Card, EmptyState, ErrorState, useToast } from "@/components/ui";
import { WrappedSkeleton } from "@/components/skeletons";
import { colors, brandTokens } from "@/constants/colors";

const MIN_WRAPPED_MONTHS = 3; // mirrors lib/reports/annual.ts

function usd(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString("en-US")}`;
}

/**
 * Compound Wrapped (growth WS-14) — the mobile mirror of /app/wrapped.
 * Stats ride GET /api/wrapped; the public share link rides the
 * GET/POST/DELETE /api/wrapped/share mirror and hands the URL to the native
 * share sheet (Share.share). The public page shows a milestones-only
 * snapshot frozen at share time — the shows/never-shows copy below is part
 * of the consent (source of truth: wrappedShareSnapshotSchema,
 * lib/mutations/wrapped-share.ts on the server).
 */
export default function WrappedScreen() {
  const toast = useToast();

  const stats = useQuery({
    queryKey: queryKeys.wrapped.stats,
    queryFn: () => api.wrapped.get(),
    staleTime: 60 * 60 * 1000,
  });
  const share = useQuery({
    queryKey: queryKeys.wrapped.share,
    queryFn: () => api.wrapped.getShare(),
    staleTime: 60 * 60 * 1000,
  });

  const createShare = useMutation({
    mutationFn: () => api.wrapped.createShare(),
    onSuccess: async (data) => {
      queryClient.setQueryData(queryKeys.wrapped.share, data);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      if (data.share) {
        // Native share sheet with the URL — the whole point of mobile share.
        try {
          await Share.share({ message: data.share.url });
        } catch {
          // User dismissed the sheet — the link is still created and visible.
        }
      }
    },
    onError: (err) => {
      const msg =
        err instanceof ApiError && err.code === "wrapped_not_ready"
          ? "Your Wrapped needs a few more months of activity before it can be shared."
          : messageForError(err);
      toast.show({ message: msg, variant: "error" });
    },
  });

  const revokeShare = useMutation({
    mutationFn: () => api.wrapped.revokeShare(),
    onSuccess: () => {
      queryClient.setQueryData(queryKeys.wrapped.share, { share: null });
      void queryClient.invalidateQueries({ queryKey: queryKeys.wrapped.share });
      toast.show({ message: "Share link turned off.", variant: "success" });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  if (stats.isLoading) {
    return (
      <Screen>
        <Header title="Compound Wrapped" />
        <WrappedSkeleton />
      </Screen>
    );
  }
  if (stats.isError) {
    return (
      <Screen>
        <Header title="Compound Wrapped" />
        <ErrorState onRetry={() => void stats.refetch()} />
      </Screen>
    );
  }

  const w = stats.data;
  if (!w || w.monthsActive < MIN_WRAPPED_MONTHS) {
    return (
      <Screen>
        <Header title="Compound Wrapped" />
        <EmptyState
          icon="🎁"
          title="Your Story Is Still Being Written"
          body={`Wrapped unlocks after about ${MIN_WRAPPED_MONTHS} months of activity — keep budgeting and it'll be waiting for you in December.`}
        />
      </Screen>
    );
  }

  const tiles: Array<{ label: string; value: string; sub?: string }> = [
    {
      label: "Months on budget",
      value: String(w.monthsActive),
      sub: `${w.transactionCount.toLocaleString("en-US")} transactions tracked`,
    },
  ];
  if (w.savingsRatePct !== null) {
    tiles.push({ label: "Savings rate", value: `${w.savingsRatePct}%`, sub: "of tracked income kept" });
  }
  if (w.debtPaidCents > 0) {
    tiles.push({ label: "Debt paid down", value: usd(w.debtPaidCents), sub: "every payment counted" });
  }
  if (w.goalsCompletedCount > 0) {
    tiles.push({ label: "Goals completed", value: String(w.goalsCompletedCount), sub: "set on purpose, hit on purpose" });
  }
  if (w.netWorthDeltaCents !== null) {
    tiles.push({
      label: "Net worth change",
      value: `${w.netWorthDeltaCents >= 0 ? "+" : "−"}${usd(Math.abs(w.netWorthDeltaCents))}`,
      sub: w.netWorthDeltaCents >= 0 ? "moving the right direction" : "tracked honestly — that's the first step",
    });
  }
  if (w.topCategory) {
    tiles.push({ label: "Biggest category", value: w.topCategory.name, sub: `${usd(w.topCategory.cents)} for the year` });
  }
  if (w.winsCelebrated > 0) {
    tiles.push({ label: "Wins celebrated", value: String(w.winsCelebrated) });
  }

  const activeShareUrl = share.data?.share?.url ?? null;
  const shareBusy = createShare.isPending || revokeShare.isPending;

  return (
    <Screen>
      <Header title="Compound Wrapped" />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32, gap: 12 }}
        refreshControl={
          <RefreshControl
            refreshing={stats.isRefetching}
            onRefresh={() => {
              void stats.refetch();
              void share.refetch();
            }}
            tintColor={colors.primary}
          />
        }
      >
        {/* Hero — decorative deep-evergreen brand surface (same both themes,
            like the web page's bg-gradient-deep-evergreen; gold-light text
            per the gold-on-dark contrast rule). */}
        <View className="rounded-3xl p-6" style={{ backgroundColor: brandTokens.deepEvergreen2 }}>
          <Text className="font-sans text-xs font-bold uppercase tracking-widest" style={{ color: brandTokens.goldLight }}>
            Compound Wrapped
          </Text>
          <Text className="mt-2 font-sans text-3xl font-bold text-white">
            Your {w.year}, Compounded
          </Text>
          <Text className="mt-2 font-sans text-sm leading-relaxed text-white/75">
            {w.monthsActive} months of showing up for your money. Here's what
            all those small, unglamorous decisions added up to.
          </Text>
        </View>

        {/* Stat tiles */}
        <View className="flex-row flex-wrap" style={{ gap: 12 }}>
          {tiles.map((t) => (
            <Card key={t.label} style={{ flexBasis: "47%", flexGrow: 1 }}>
              <Text className="font-sans text-xs uppercase tracking-wide text-muted-foreground">
                {t.label}
              </Text>
              <Text className="mt-1 font-sans text-xl font-bold text-foreground">{t.value}</Text>
              {t.sub ? (
                <Text className="mt-1 font-sans text-xs text-muted-foreground">{t.sub}</Text>
              ) : null}
            </Card>
          ))}
        </View>

        {/* Public share link */}
        <Card>
          <Text className="font-sans text-base font-semibold text-foreground">
            Share it (without oversharing)
          </Text>
          <Text className="mt-2 font-sans text-xs leading-relaxed text-muted-foreground">
            Create a public link anyone can open. It shows only milestones —
            months on budget, transactions tracked, savings rate (%), goals
            completed, wins celebrated, whether you paid down debt and whether
            your net worth grew, your budgeting style, and a few playful
            titles.
          </Text>
          <Text className="mt-2 font-sans text-xs leading-relaxed text-muted-foreground">
            It never shows dollar amounts, balances, account or bank names,
            merchants, category names, or your name. The page is frozen when
            you share it, and you can turn it off any time.
          </Text>

          {activeShareUrl ? (
            <View className="mt-4" style={{ gap: 10 }}>
              <View className="rounded-xl border border-border bg-muted px-3 py-2.5">
                <Text className="font-sans text-xs text-foreground" numberOfLines={2}>
                  {activeShareUrl}
                </Text>
              </View>
              <Button
                variant="secondary"
                loading={createShare.isPending}
                disabled={shareBusy}
                onPress={() => {
                  void Share.share({ message: activeShareUrl }).catch(() => {});
                }}
                accessibilityLabel="Share your Wrapped link"
              >
                Share link
              </Button>
              <Button
                variant="ghost"
                loading={revokeShare.isPending}
                disabled={shareBusy}
                onPress={() => revokeShare.mutate()}
                accessibilityLabel="Turn off your public Wrapped link"
              >
                Unshare — turn this link off
              </Button>
            </View>
          ) : (
            <View className="mt-4">
              <Button
                variant="primary"
                loading={createShare.isPending}
                disabled={shareBusy}
                onPress={() => createShare.mutate()}
                accessibilityLabel="Create your public Wrapped link"
              >
                Create my public link
              </Button>
            </View>
          )}
        </Card>

        <Text className="font-sans text-xs leading-relaxed text-muted-foreground">
          Numbers are household-scoped and use the same transfer-and-reward
          exclusions as your reports.
        </Text>
      </ScrollView>
    </Screen>
  );
}
