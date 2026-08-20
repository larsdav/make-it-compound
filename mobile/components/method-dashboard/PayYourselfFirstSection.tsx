import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency, type PayYourselfFirstTargetTypeWire } from "@compound/shared";
import { api } from "../../lib/api";
import { queryKeys } from "../../constants/queryKeys";
import { queryClient } from "../../lib/queryClient";
import { trackEvent } from "../../lib/analytics";
import { messageForError } from "../../lib/errors/messages";
import { ActionSheet, Badge, Button, Card, CurrencyInput, SkeletonRow, useToast } from "../ui";
import { FeedFooter, collapseFeed } from "./FeedFooter";
import { colors } from "../../constants/colors";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

// Percentage bounds mirror the server's savings-target validation (1–95).
const MIN_PCT = 1;
const MAX_PCT = 95;

/** Progress fill vs available (web parity): green < 80%, amber 80–100%,
 *  danger over. */
function progressColor(spent: number, available: number): string {
  if (available <= 0) return colors.muted;
  const ratio = spent / available;
  if (ratio > 1) return colors.danger;
  if (ratio >= 0.8) return colors.warning;
  return colors.success;
}

/**
 * Pay Yourself First dashboard section (mobile mirror of
 * components/dashboard/pay-yourself-first/PayYourselfFirstDashboard.tsx):
 * the one available-to-spend number, savings-transfer status (best-effort
 * framing — 'untrackable' reads "status unknown", never "not recorded"),
 * the 60-day upgrade prompt, and the plain feed with NO category metadata —
 * the simplicity is the method. Tapping a row opens the flag-for-coach
 * action (PYF's one per-transaction action).
 *
 * With `canEdit` (the /budget render, owner only — partners and the home
 * dashboard stay read-only, web parity) the savings block carries an inline
 * editor for the method's one editable number. Saving goes through the
 * onboarding savings-target route, which recomputes both derived values
 * (savings_target_cents, available_to_spend_cents) on every save (Sprint 6
 * rule); available-to-spend stays income − target, nothing else.
 */
export function PayYourselfFirstSection({ canEdit = false }: { canEdit?: boolean }) {
  const toast = useToast();
  const router = useRouter();
  const [flagTxnId, setFlagTxnId] = useState<string | null>(null);
  const [promptHidden, setPromptHidden] = useState(false);
  const [feedExpanded, setFeedExpanded] = useState(false);

  // Inline savings-target editing (canEdit only).
  const [editingTarget, setEditingTarget] = useState(false);
  const [draftType, setDraftType] = useState<PayYourselfFirstTargetTypeWire>("fixed_amount");
  const [draftPct, setDraftPct] = useState(15);
  const [draftFixedCents, setDraftFixedCents] = useState<number | null>(null);

  const summary = useQuery({
    queryKey: queryKeys.budgetMethod.payYourselfFirstSummary,
    queryFn: () => api.budgetMethod.payYourselfFirst.summary(),
    staleTime: 5 * 60 * 1000,
  });

  const flag = useMutation({
    mutationFn: ({ transactionId, flagged }: { transactionId: string; flagged: boolean }) =>
      api.budgetMethod.payYourselfFirst.flagTransaction(transactionId, flagged),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("transaction_categorized", { method: "pay_yourself_first" });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.budgetMethod.payYourselfFirstSummary,
      });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
    onSettled: () => setFlagTxnId(null),
  });

  const dismissPrompt = useMutation({
    mutationFn: () => api.budgetMethod.payYourselfFirst.dismissUpgradePrompt(),
  });

  const saveTarget = useMutation({
    mutationFn: () =>
      api.budgetMethod.payYourselfFirst.saveSavingsTarget(
        draftType,
        draftType === "percentage" ? draftPct : (draftFixedCents ?? 0),
      ),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setEditingTarget(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.payYourselfFirstSummary });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.settings });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      toast.show({ message: "Savings target updated.", variant: "success" });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  function startEditTarget() {
    if (!summary.data) return;
    const d = summary.data;
    setDraftType(d.savingsTargetType);
    setDraftPct(d.savingsTargetType === "percentage" ? d.savingsTargetValue : 15);
    setDraftFixedCents(d.savingsTargetType === "fixed_amount" ? d.savingsTargetValue : null);
    setEditingTarget(true);
  }

  if (summary.isError) {
    return (
      <View className="mt-5 px-4">
        <Card>
          <Text className="font-sans text-sm text-muted-foreground">
            Couldn&apos;t load your plan right now.{" "}
            <Text className="font-semibold text-primary" onPress={() => void summary.refetch()}>
              Try again
            </Text>
          </Text>
        </Card>
      </View>
    );
  }

  const data = summary.data;
  if (!data) {
    return (
      <View className="mt-5 px-4">
        <Card>{[0, 1, 2].map((i) => <SkeletonRow key={i} />)}</Card>
      </View>
    );
  }

  const available = data.availableToSpendCents;
  const pct = available > 0 ? Math.min(100, Math.round((data.spentCents / available) * 100)) : 0;
  const flagTxn = data.transactions.find((t) => t.id === flagTxnId) ?? null;

  const draftFixedValid =
    draftFixedCents !== null && draftFixedCents > 0 &&
    (data.monthlyIncomeCents === null || draftFixedCents < data.monthlyIncomeCents);
  const draftValid =
    draftType === "percentage" ? draftPct >= MIN_PCT && draftPct <= MAX_PCT : draftFixedValid;

  return (
    <View className="mt-5 px-4">
      <Text className="mb-2 font-sans text-base font-semibold text-foreground">Your plan</Text>
      <Card>
        {/* The number that matters */}
        <View className="items-center">
          <Text className="font-sans text-xs font-bold uppercase tracking-widest text-muted-foreground">
            Available to spend this month
          </Text>
          <Text className="mt-1 font-sans text-4xl font-bold text-foreground">
            {formatCurrency(available, { compact: true })}
          </Text>
        </View>
        <View
          className="mt-3 h-3 overflow-hidden rounded-full"
          style={{ backgroundColor: colors.muted }}
          accessibilityRole="progressbar"
          accessibilityLabel={`Spent ${formatCurrency(data.spentCents, { compact: true })} of ${formatCurrency(available, { compact: true })} available`}
        >
          <View
            className="h-full rounded-full"
            style={{ width: `${Math.max(2, pct)}%`, backgroundColor: progressColor(data.spentCents, available) }}
          />
        </View>
        <View className="mt-2 flex-row items-center justify-between">
          <Text className="font-sans text-xs text-muted-foreground">
            Spent so far: {formatCurrency(data.spentCents, { compact: true })}
          </Text>
          <Text
            className="font-sans text-xs"
            style={{ color: data.remainingCents < 0 ? colors.danger : colors.mutedForeground }}
          >
            {data.remainingCents >= 0
              ? `Remaining: ${formatCurrency(data.remainingCents, { compact: true })}`
              : `Over by ${formatCurrency(Math.abs(data.remainingCents), { compact: true })}`}
          </Text>
        </View>

        {/* Savings status */}
        <View className="mt-4 rounded-2xl p-3" style={{ backgroundColor: colors.muted }}>
          <View className="flex-row items-center justify-between">
            <Text className="font-sans text-xs font-bold uppercase tracking-widest text-muted-foreground">
              Savings this month
            </Text>
            {canEdit && !editingTarget ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Edit savings target"
                onPress={startEditTarget}
                className="items-center justify-center px-2 active:opacity-70"
                style={{ minHeight: 32 }}
              >
                <Text className="font-sans text-xs font-semibold text-primary">Edit</Text>
              </Pressable>
            ) : null}
          </View>

          {canEdit && editingTarget ? (
            <View className="mt-2">
              {/* Segmented control: fixed $ vs % of income */}
              <View
                className="mb-3 flex-row rounded-2xl border p-1"
                style={{ borderColor: colors.border }}
                accessibilityRole="radiogroup"
              >
                {([
                  ["fixed_amount", "Dollar amount"],
                  ["percentage", "% of income"],
                ] as const).map(([type, label]) => {
                  const active = draftType === type;
                  return (
                    <Pressable
                      key={type}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: active }}
                      onPress={() => setDraftType(type)}
                      className="flex-1 items-center justify-center rounded-xl active:opacity-70"
                      style={{
                        minHeight: MIN_TOUCH_TARGET,
                        backgroundColor: active ? colors.primary : "transparent",
                      }}
                    >
                      <Text
                        className="font-sans text-sm font-semibold"
                        style={{ color: active ? colors.onPrimary : colors.foreground }}
                      >
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {draftType === "fixed_amount" ? (
                <CurrencyInput
                  valueCents={draftFixedCents}
                  onChangeCents={setDraftFixedCents}
                  accessibilityLabel="Monthly savings target in dollars"
                />
              ) : (
                <View className="flex-row items-center justify-between rounded-2xl border bg-surface p-3" style={{ borderColor: colors.border }}>
                  <Text className="font-sans text-base font-bold text-foreground">Save {draftPct}% of income</Text>
                  <View className="flex-row items-center gap-3">
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Decrease savings percentage"
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setDraftPct((p) => Math.max(MIN_PCT, p - 1));
                      }}
                      className="items-center justify-center rounded-full border border-border active:opacity-70"
                      style={{ width: MIN_TOUCH_TARGET, height: MIN_TOUCH_TARGET }}
                    >
                      <Text className="font-sans text-xl text-foreground">−</Text>
                    </Pressable>
                    <Text className="font-sans text-xl font-bold text-foreground" style={{ minWidth: 52, textAlign: "center" }}>
                      {draftPct}%
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Increase savings percentage"
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setDraftPct((p) => Math.min(MAX_PCT, p + 1));
                      }}
                      className="items-center justify-center rounded-full border border-border active:opacity-70"
                      style={{ width: MIN_TOUCH_TARGET, height: MIN_TOUCH_TARGET }}
                    >
                      <Text className="font-sans text-xl text-foreground">＋</Text>
                    </Pressable>
                  </View>
                </View>
              )}

              <View className="mt-3 flex-row gap-2">
                <View className="flex-1">
                  <Button
                    size="sm"
                    loading={saveTarget.isPending}
                    disabled={!draftValid}
                    onPress={() => saveTarget.mutate()}
                  >
                    Save target
                  </Button>
                </View>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={saveTarget.isPending}
                  onPress={() => setEditingTarget(false)}
                >
                  Cancel
                </Button>
              </View>
            </View>
          ) : (
            <Text className="mt-0.5 font-sans text-sm font-bold text-foreground">
              {formatCurrency(data.savingsTargetCents, { compact: true })} target
              {data.savingsTargetBasis === "gross" ? (
                <Text className="font-sans text-xs font-normal text-muted-foreground"> of gross pay</Text>
              ) : null}
            </Text>
          )}
          {/* Mirrors the web card: name the pre-tax share so the larger saved
              figure is never an unexplained jump. */}
          {data.savingsTargetBasis === "gross" && (data.transferPretaxCents ?? 0) > 0 ? (
            <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
              Includes {formatCurrency(data.transferPretaxCents ?? 0, { compact: true })} from your
              401(k)/HSA · {formatCurrency(Math.max(0, data.savingsTargetCents - (data.transferPretaxCents ?? 0)), { compact: true })} to move from checking
            </Text>
          ) : null}
          {data.transferStatus === "detected" ? (
            <Text className="mt-0.5 font-sans text-xs" style={{ color: colors.success }}>
              ✓ Transfer recorded
              {data.transferDetectedDate ? ` — ${data.transferDetectedDate}` : ""}
            </Text>
          ) : data.transferStatus === "partial" ? (
            <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
              {formatCurrency(data.transferSavedCents ?? 0, { compact: true })} of{" "}
              {formatCurrency(data.savingsTargetCents, { compact: true })} saved so far
            </Text>
          ) : data.transferStatus === "not_detected" ? (
            <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
              Transfer not recorded yet
            </Text>
          ) : (
            <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
              Transfer status unknown — connect a savings account to track this
            </Text>
          )}
        </View>
      </Card>

      {/* 60-day upgrade prompt (dismissible, once) */}
      {data.upgradePrompt.eligible && !promptHidden ? (
        <View className="mt-3">
          <Card>
            <Text className="font-sans text-sm text-foreground">
              You&apos;ve been saving consistently for 2 months — nice work. Ready to see where
              the rest of your money goes?
            </Text>
            <View className="mt-3 flex-row items-center gap-3">
              <Button
                size="sm"
                onPress={() =>
                  router.push(data.upgradePrompt.hasCoach ? "/(app)/coach" : "/(app)/settings/budget-method")
                }
              >
                {data.upgradePrompt.hasCoach ? "Ask my coach" : "Explore other methods"}
              </Button>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setPromptHidden(true);
                  dismissPrompt.mutate();
                }}
                className="items-center justify-center active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET }}
              >
                <Text className="font-sans text-xs font-semibold text-muted-foreground">Dismiss</Text>
              </Pressable>
            </View>
          </Card>
        </View>
      ) : null}

      {/* Plain feed — no category metadata, by design */}
      {data.transactions.length > 0 ? (
        <View className="mt-3">
          <Card>
            <Text className="mb-1 font-sans text-xs font-bold uppercase tracking-widest text-muted-foreground">
              Recent spending
            </Text>
            {/* Collapsed feed pins flagged rows — flagging is the feed's one
                action; the transactions screen has no flag affordance. */}
            {collapseFeed(data.transactions, feedExpanded, (t) => t.flagged).map((t) => (
              <Pressable
                key={t.id}
                accessibilityRole="button"
                accessibilityLabel={
                  t.flagged
                    ? `${t.merchant}, flagged for your coach — tap to change`
                    : `Flag ${t.merchant} for your coach`
                }
                onPress={() => setFlagTxnId(t.id)}
                className="flex-row items-center gap-2 active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET }}
              >
                <Text className="flex-1 font-sans text-sm text-foreground" numberOfLines={1}>
                  {t.merchant}
                </Text>
                <Text className="font-sans text-sm font-semibold text-foreground">
                  {formatCurrency(t.amountCents, { compact: true })}
                </Text>
                {t.flagged ? <Badge label="⚑ Flagged" variant="warning" /> : null}
              </Pressable>
            ))}
            <FeedFooter
              total={data.transactions.length}
              shownCount={collapseFeed(data.transactions, feedExpanded, (t) => t.flagged).length}
              expanded={feedExpanded}
              onToggle={() => setFeedExpanded((e) => !e)}
            />
          </Card>
        </View>
      ) : null}

      <ActionSheet
        isOpen={flagTxn !== null}
        onClose={() => setFlagTxnId(null)}
        title={flagTxn ? flagTxn.merchant : ""}
        actions={
          flagTxn
            ? [
                flagTxn.flagged
                  ? {
                      label: "Remove Flag",
                      onPress: () => flag.mutate({ transactionId: flagTxn.id, flagged: false }),
                    }
                  : {
                      label: "Flag for my coach",
                      onPress: () => flag.mutate({ transactionId: flagTxn.id, flagged: true }),
                    },
              ]
            : []
        }
      />
    </View>
  );
}

