import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { api } from "@/lib/api";
import { messageForError } from "@/lib/errors/messages";
import { TransactionRow, InlineAlert } from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";
import { SmartSearchSkeleton } from "./SmartSearchSkeleton";
import { SmartSearchExampleChips } from "./SmartSearchExampleChips";
import { formatIntentPills, isSmartSearchEligible, toRowTransaction } from "./smart-search";

export interface SmartSearchSectionProps {
  /** The debounced search text — same value driving the plain server-side
   *  `q` filter, so the two searches always agree on what "the query" is. */
  query: string;
  /** Tapping a result row navigates like the plain list's rows do. */
  onOpenTransaction: (id: string) => void;
  /** Lets the empty-results state's example chips refill the search box
   *  (owned by the parent screen's `searchText` state). */
  onExampleSelect: (query: string) => void;
}

/**
 * "Smart results" section (2026-07-14 mobile parity; unified same day) —
 * sits under the plain filtered results and AUTO-RUNS for any eligible
 * query (see `isSmartSearchEligible`): there is deliberately only ONE
 * search box on the screen, and smart results load from the same debounced
 * text with no extra tap (the earlier tap-to-trigger row read as a second,
 * separate search). Intent pills, reused TransactionRow list, thumbs
 * feedback.
 */
export function SmartSearchSection({ query, onOpenTransaction, onExampleSelect }: SmartSearchSectionProps) {
  const eligible = isSmartSearchEligible(query);
  const [feedback, setFeedback] = useState<"up" | "down" | null>(null);

  const search = useMutation({
    mutationFn: (q: string) => api.transactions.search({ query: q, limit: 20 }),
  });

  // Auto-run per debounced query: reset the per-query feedback state and
  // fire the search for eligible text (parent debounce means at most one
  // request per typing pause; the route rate-limits at 30/min as backstop).
  useEffect(() => {
    setFeedback(null);
    if (isSmartSearchEligible(query)) {
      search.mutate(query);
    } else {
      search.reset();
    }
    // search is a stable useMutation return (new object each render, but its
    // .mutate/.reset identities aren't what gate this effect) — query only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  if (!eligible) return null;

  const runSearch = () => {
    setFeedback(null);
    search.mutate(query);
  };

  const submitFeedback = (verdict: "up" | "down") => {
    // Optimistic — the row flips to "Thanks!" immediately; the POST is
    // fire-and-forget and never blocks or errors the search UI.
    setFeedback(verdict);
    void Haptics.selectionAsync();
    void api.feedback
      .submit({ surface: "txn_search", verdict, context: query.slice(0, 200) })
      .catch(() => {
        // Best-effort tuning signal only — swallow.
      });
  };

  if (search.isPending) {
    return <SmartSearchSkeleton />;
  }

  if (search.isError) {
    return (
      <View className="mx-4 mb-4 mt-1">
        <InlineAlert
          variant="danger"
          message={messageForError(search.error)}
          action={{ label: "Retry", onPress: runSearch }}
        />
      </View>
    );
  }

  const data = search.data;
  if (!data) return null;

  const pills = data.intent ? formatIntentPills(data.intent) : [];

  return (
    <View className="mb-2 mt-1">
      <View className="mb-1 px-4">
        <Text className="font-sans text-xs font-semibold uppercase text-muted-foreground">
          Smart results
        </Text>
      </View>

      {pills.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 16, gap: 8, paddingBottom: 8 }}
        >
          {pills.map((pill) => (
            <View key={pill} className="rounded-full px-3 py-1" style={{ backgroundColor: colors.muted }}>
              <Text className="font-sans text-xs font-medium text-foreground">{pill}</Text>
            </View>
          ))}
        </ScrollView>
      ) : null}

      {data.transactions.length === 0 ? (
        <View className="items-center px-8 py-6">
          <Text className="mb-1 text-center font-sans text-sm font-semibold text-foreground">
            No smart matches either
          </Text>
          <Text className="mb-3 text-center font-sans text-xs text-muted-foreground">
            Try one of these instead:
          </Text>
          <SmartSearchExampleChips onSelect={onExampleSelect} />
        </View>
      ) : (
        data.transactions.map((hit) => (
          <TransactionRow
            key={hit.id}
            transaction={toRowTransaction(hit)}
            categoryName={hit.category?.name ?? null}
            categoryIcon={hit.category?.icon ?? null}
            categoryColor={hit.category?.color ?? null}
            onPress={() => onOpenTransaction(hit.id)}
          />
        ))
      )}

      {/* Thumbs feedback — best-effort tuning signal (POST /api/feedback). */}
      <View className="mt-2 flex-row items-center gap-2 px-4">
        {feedback ? (
          <Text className="font-sans text-xs text-muted-foreground">Thanks for the feedback!</Text>
        ) : (
          <>
            <Text className="font-sans text-xs text-muted-foreground">Helpful?</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Smart search results were helpful"
              onPress={() => submitFeedback("up")}
              className="items-center justify-center active:opacity-70"
              style={{ minWidth: MIN_TOUCH_TARGET, minHeight: MIN_TOUCH_TARGET }}
            >
              <Text className="text-base">👍</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Smart search results were not helpful"
              onPress={() => submitFeedback("down")}
              className="items-center justify-center active:opacity-70"
              style={{ minWidth: MIN_TOUCH_TARGET, minHeight: MIN_TOUCH_TARGET }}
            >
              <Text className="text-base">👎</Text>
            </Pressable>
          </>
        )}
      </View>
    </View>
  );
}
