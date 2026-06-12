import { memo } from "react";
import { Pressable, Text, View } from "react-native";
import ReanimatedSwipeable from "react-native-gesture-handler/ReanimatedSwipeable";
import type { Transaction } from "@compound/shared";
import { formatDate } from "@compound/shared";
import { CurrencyDisplay } from "./CurrencyDisplay";
import { Badge } from "./Badge";
import { colors } from "../../constants/colors";

export interface TransactionRowProps {
  transaction: Transaction;
  /** Resolved from the categories query by the parent (the wire row only
   *  carries categoryId). */
  categoryName?: string | null;
  categoryIcon?: string | null;
  /** Category hex color — tints the glyph circle so rows are scannable by
   *  category at a glance (mirrors the web transactions table). */
  categoryColor?: string | null;
  onPress?: () => void;
  showCategory?: boolean;
  /** When set, swiping left reveals a "Categorize" action. */
  onCategorize?: () => void;
}

function CategorizeAction({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Categorize"
      onPress={onPress}
      className="items-center justify-center px-5"
      style={{ backgroundColor: colors.warning }}
    >
      <Text className="font-sans text-sm font-semibold text-white">Categorize</Text>
    </Pressable>
  );
}

/**
 * One transaction line: category glyph, merchant + meta, signed amount.
 * Wire `amountCents` is positive for spend (Plaid convention) — display
 * negates it so debits read red/negative and credits green/positive.
 */
function TransactionRowInner({
  transaction,
  categoryName,
  categoryIcon,
  categoryColor,
  onPress,
  showCategory = true,
  onCategorize,
}: TransactionRowProps) {
  const t = transaction;
  const title = t.merchantName ?? t.name;
  // "18" ≈ 9% alpha — same wash the web category manager uses for glyph tiles.
  const glyphBg = categoryColor ? `${categoryColor}18` : colors.muted;

  const row = (
    <Pressable
      accessibilityRole={onPress ? "button" : undefined}
      onPress={onPress}
      disabled={!onPress}
      className={`w-full flex-row items-center gap-3 bg-surface px-4 py-2 ${onPress ? "active:bg-muted" : ""}`}
      style={{ minHeight: 60 }}
    >
      <View
        className="items-center justify-center rounded-full"
        style={{ width: 40, height: 40, backgroundColor: glyphBg }}
      >
        <Text className="text-lg">{categoryIcon ?? "💳"}</Text>
      </View>
      <View className="flex-1">
        <Text className="font-sans text-base font-medium text-foreground" numberOfLines={1}>
          {title}
        </Text>
        <View className="mt-0.5 flex-row items-center gap-2">
          {showCategory ? (
            <Badge label={categoryName ?? "Uncategorized"} variant={categoryName ? "default" : "warning"} />
          ) : null}
          {/* Method bucket chip (web parity): the method-budget assignment
              for mapping-table methods. Absent for plan-ahead / PYF / older
              servers (wire field is optional). */}
          {t.methodBucket ? <Badge label={t.methodBucket} variant="success" /> : null}
          <Text className="font-sans text-xs text-muted-foreground">
            {formatDate(t.date, "short")}
            {t.pending ? " · Pending" : ""}
          </Text>
        </View>
      </View>
      <CurrencyDisplay amountCents={-t.amountCents} colorCoded showSign={t.amountCents < 0} />
    </Pressable>
  );

  if (!onCategorize) return row;

  return (
    <ReanimatedSwipeable
      friction={2}
      rightThreshold={40}
      renderRightActions={() => <CategorizeAction onPress={onCategorize} />}
      overshootRight={false}
    >
      {row}
    </ReanimatedSwipeable>
  );
}

/** Memoized — list rows must not re-render when an unrelated row changes.
 *  Parents should pass stable (useCallback) handlers for the memo to bite. */
export const TransactionRow = memo(TransactionRowInner);
