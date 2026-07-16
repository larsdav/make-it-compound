import { memo } from "react";
import { Image, Pressable, Text, View } from "react-native";
import ReanimatedSwipeable from "react-native-gesture-handler/ReanimatedSwipeable";
import type { Transaction } from "@compound/shared";
import { formatDate, ownerInitials } from "@compound/shared";
import { CurrencyDisplay } from "./CurrencyDisplay";
import { Badge } from "./Badge";
import { MerchantAvatar } from "./MerchantAvatar";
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
  /** Long-press handler — e.g. to enter multi-select mode on a list. */
  onLongPress?: () => void;
  showCategory?: boolean;
  /** When set, swiping left reveals a "Categorize" action. */
  onCategorize?: () => void;
}

/** Household attribution chip (web parity): a small avatar + name shown on a
 *  sibling member's transaction so it's clear whose spend it is. Avatar falls
 *  back to brand-green initials when the member has no uploaded photo. */
function OwnerChip({ owner }: { owner: { name: string; avatarUrl: string | null } }) {
  return (
    <View className="flex-row items-center gap-1">
      {owner.avatarUrl ? (
        <Image
          source={{ uri: owner.avatarUrl }}
          style={{ width: 16, height: 16, borderRadius: 8, backgroundColor: colors.muted }}
        />
      ) : (
        // Initials fallback mirrors the household-settings member avatar:
        // muted circle + primary-tinted initials (avoids white-on-pine, which
        // fails dark-mode contrast).
        <View
          className="items-center justify-center rounded-full"
          style={{ width: 16, height: 16, backgroundColor: colors.muted }}
        >
          <Text className="font-sans text-[8px] font-bold text-primary">{ownerInitials(owner.name)}</Text>
        </View>
      )}
      <Text className="font-sans text-xs text-muted-foreground" numberOfLines={1}>
        {owner.name}
      </Text>
    </View>
  );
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
  onLongPress,
  showCategory = true,
  onCategorize,
}: TransactionRowProps) {
  const t = transaction;
  const title = t.merchantName ?? t.name;

  const row = (
    <Pressable
      accessibilityRole={onPress ? "button" : undefined}
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={!onPress}
      className={`w-full flex-row items-center gap-3 bg-surface px-4 py-2 ${onPress ? "active:bg-muted" : ""}`}
      style={{ minHeight: 60 }}
    >
      {/* Plaid-enriched merchant logo (web parity); falls back to the
          category glyph circle when there's no usable logo. */}
      <MerchantAvatar logoUrl={t.logoUrl} icon={categoryIcon} color={categoryColor} />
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
          {/* Household attribution (web parity): non-null only for a sibling
              member's row, where the row is also read-only. */}
          {t.owner ? <OwnerChip owner={t.owner} /> : null}
          <Text className="font-sans text-xs text-muted-foreground">
            {formatDate(t.date, "short")}
            {t.pending ? " · Pending" : ""}
          </Text>
        </View>
        {/* Receipt item-search hit (2026-07-16, web parity): why this row
            matched the search when the txn name doesn't say so. Optional
            wire field — absent off-search / on older servers. */}
        {t.receiptItemMatch ? (
          <Text className="mt-0.5 font-sans text-xs text-muted-foreground" numberOfLines={1}>
            Receipt: {t.receiptItemMatch}
          </Text>
        ) : null}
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
