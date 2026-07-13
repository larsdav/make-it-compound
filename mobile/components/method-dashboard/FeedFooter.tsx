import { Pressable, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

/**
 * Collapsed recent-spending feed for the method dashboard sections (mobile
 * mirror of components/dashboard/MethodDashboardCard.tsx's collapseFeed +
 * FeedFooter): the feed renders FEED_COLLAPSED_ROWS rows behind a show-all
 * expander so the dashboard never becomes a month-long scroll — the
 * transactions tab is the full ledger.
 */

/** Rows visible while collapsed — matches the skeleton convention (5
 *  transaction rows) so the wireframe and the collapsed state agree. */
export const FEED_COLLAPSED_ROWS = 5;

/**
 * Collapse a month feed to its first FEED_COLLAPSED_ROWS rows, preserving
 * order. `pin` keeps a row visible past the fold even while collapsed —
 * PYF pins flagged rows so a coach-review flag never hides behind the
 * expander (flagging is the feed's one action; the transactions screen has
 * no flag affordance).
 */
export function collapseFeed<T>(rows: T[], expanded: boolean, pin?: (row: T) => boolean): T[] {
  if (expanded || rows.length <= FEED_COLLAPSED_ROWS) return rows;
  return rows.filter((row, i) => i < FEED_COLLAPSED_ROWS || (pin ? pin(row) : false));
}

/**
 * Footer under the feed: the expand/collapse toggle (only when rows are
 * hidden or the feed is expanded) plus the escape hatch to the transactions
 * tab. The count is the fetched feed (month-scoped, API-capped), not the
 * whole ledger.
 */
export function FeedFooter({
  total,
  shownCount,
  expanded,
  onToggle,
}: {
  total: number;
  shownCount: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const router = useRouter();
  const collapsible = expanded || shownCount < total;
  return (
    <View className="mt-1 flex-row items-center justify-between gap-3">
      {collapsible ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={expanded ? "Show fewer transactions" : `Show all ${total} transactions this month`}
          onPress={onToggle}
          className="justify-center active:opacity-70"
          style={{ minHeight: MIN_TOUCH_TARGET }}
        >
          <Text className="font-sans text-xs font-semibold text-muted-foreground">
            {expanded ? "Show less ▴" : `Show all this month (${total}) ▾`}
          </Text>
        </Pressable>
      ) : (
        <View />
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="View all transactions"
        onPress={() => router.push("/(app)/transactions")}
        className="justify-center active:opacity-70"
        style={{ minHeight: MIN_TOUCH_TARGET }}
      >
        <Text className="font-sans text-xs font-semibold text-primary">View all →</Text>
      </Pressable>
    </View>
  );
}
