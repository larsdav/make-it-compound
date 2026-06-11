import { memo } from "react";
import { Pressable, Text, View } from "react-native";
import { formatCurrency, calcPercentUsed } from "@compound/shared";
import { Card } from "./Card";
import { BudgetProgressBar } from "./BudgetProgressBar";
import { CurrencyDisplay } from "./CurrencyDisplay";
import { TrendChip } from "./TrendChip";
import { colors } from "../../constants/colors";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

/** The view-model both the dashboard and budget screens render — a category
 *  joined with its month envelope. Built from the budget/dashboard APIs. */
export interface BudgetCategoryView {
  categoryId: string;
  name: string;
  /** Emoji glyph (categories.icon) — nullable in the wire shape. */
  icon: string | null;
  /** Category hex color — tints the glyph tile (mirrors the web budget page).
   *  Omit/null falls back to the plain glyph. */
  color?: string | null;
  spentCents: number;
  /** Full envelope: amount + rollover. */
  budgetedCents: number;
  /** Carryover from last month folded into `budgetedCents`. Omit/0 hides
   *  the callout on the full variant. */
  rolloverCents?: number;
  /** budgets row id — needed for the rollover toggle PATCH. */
  budgetId?: string;
  /** Whether unspent budget carries to next month (budgets.rollover). */
  rolloverEnabled?: boolean;
  /** Last month's net spend — drives the MoM trend chip on the full
   *  variant. Omit/null hides the chip (no prior-month data). */
  previousMonthSpentCents?: number | null;
}

export interface CategoryCardProps {
  category: BudgetCategoryView;
  variant: "compact" | "full";
  onPress?: () => void;
  /** Full variant only: tapping the budgeted amount starts an inline edit. */
  onEditTarget?: () => void;
  readOnly?: boolean;
}

/**
 * Budget envelope card.
 *  • compact — fixed-width tile for the dashboard's horizontal rail.
 *  • full    — list row for the budget screen, with remaining + edit affordance.
 */
function CategoryCardInner({
  category,
  variant,
  onPress,
  onEditTarget,
  readOnly = false,
}: CategoryCardProps) {
  const { name, icon, color, spentCents, budgetedCents } = category;
  const remaining = budgetedCents - spentCents;
  const pct = Math.round(calcPercentUsed(spentCents, budgetedCents));
  // "18" ≈ 9% alpha — same wash the web category manager uses for glyph tiles.
  const glyphTile = color
    ? { backgroundColor: `${color}18`, borderRadius: 10, paddingHorizontal: 4, paddingVertical: 2 }
    : undefined;

  if (variant === "compact") {
    return (
      <Card onPress={onPress} style={{ width: 140, marginRight: 12 }}>
        <View className="self-start" style={glyphTile}>
          <Text className="text-2xl">{icon ?? "📊"}</Text>
        </View>
        <Text className="mt-1 font-sans text-sm font-semibold text-foreground" numberOfLines={1}>
          {name}
        </Text>
        <View className="mt-2">
          <BudgetProgressBar spentCents={spentCents} budgetedCents={budgetedCents} />
        </View>
        <Text className="mt-1 font-sans text-xs text-muted-foreground">
          {formatCurrency(spentCents, { compact: true })} / {formatCurrency(budgetedCents, { compact: true })}
        </Text>
      </Card>
    );
  }

  return (
    <Card onPress={onPress} style={{ marginBottom: 10 }}>
      <View className="flex-row items-center justify-between">
        <View className="flex-1 flex-row items-center gap-2 pr-2">
          <View style={glyphTile}>
            <Text className="text-xl">{icon ?? "📊"}</Text>
          </View>
          <Text className="flex-1 font-sans text-base font-semibold text-foreground" numberOfLines={1}>
            {name}
          </Text>
        </View>
        {readOnly ? (
          <Text className="font-sans text-sm text-muted-foreground">
            {formatCurrency(spentCents)} / {formatCurrency(budgetedCents)}
          </Text>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Edit ${name} budget`}
            onPress={onEditTarget}
            className="items-end justify-center active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
          >
            <Text className="font-sans text-sm text-muted-foreground">
              {formatCurrency(spentCents)} / <Text style={{ color: colors.primary }}>{formatCurrency(budgetedCents)}</Text>
            </Text>
          </Pressable>
        )}
      </View>
      <View className="mt-2">
        <BudgetProgressBar spentCents={spentCents} budgetedCents={budgetedCents} />
      </View>
      {category.rolloverCents ? (
        <Text className="mt-1 font-sans text-xs text-muted-foreground">
          {category.rolloverCents > 0
            ? `↻ includes ${formatCurrency(category.rolloverCents, { compact: true })} carried over from last month`
            : `↻ ${formatCurrency(Math.abs(category.rolloverCents), { compact: true })} overspend carried from last month`}
        </Text>
      ) : null}
      <View className="mt-1.5 flex-row items-center justify-between">
        <View className="flex-row items-center gap-2">
          <Text className="font-sans text-xs text-muted-foreground">{pct}% used</Text>
          <TrendChip currentCents={spentCents} previousCents={category.previousMonthSpentCents} />
        </View>
        <View className="flex-row items-center gap-1">
          <Text className="font-sans text-xs text-muted-foreground">
            {remaining >= 0 ? "remaining" : "over"}
          </Text>
          <CurrencyDisplay
            amountCents={Math.abs(remaining)}
            size="sm"
            style={{ color: remaining < 0 ? colors.danger : colors.primary }}
          />
        </View>
      </View>
    </Card>
  );
}

/** Memoized — budget rows must not re-render when an unrelated row changes.
 *  Parents should pass stable (useCallback) handlers for the memo to bite. */
export const CategoryCard = memo(CategoryCardInner);
