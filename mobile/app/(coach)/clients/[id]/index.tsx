import { useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  calcPercentUsed,
  currentMonthKey,
  formatCurrency,
  formatDate,
  monthLabel,
} from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { clientInitials } from "@/components/ui/ClientCard";
import { SessionBriefCard } from "@/components/SessionBriefCard";
import { CoachWorkflows } from "@/components/CoachWorkflows";
import { sharePdf } from "@/lib/share-pdf";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import {
  ActionSheet,
  Badge,
  BottomSheet,
  Button,
  Card,
  CategoryCard,
  ErrorState,
  InlineAlert,
  Input,
  Skeleton,
  TransactionRow,
  useToast,
} from "@/components/ui";
import {
  BudgetCategoryCardSkeleton,
  ClientDetailSkeleton,
  TransactionRowSkeleton,
} from "@/components/skeletons";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

const HEALTH_BADGE: Record<
  string,
  { label: string; variant: "success" | "warning" | "danger" | "default" }
> = {
  on_track:        { label: "On Track", variant: "success" },
  over_budget:     { label: "Over Budget", variant: "danger" },
  needs_attention: { label: "Needs Attention", variant: "warning" },
  no_data:         { label: "No Budget Data", variant: "default" },
};

/** Small icon + label tile used in the client-detail quick-actions row.
 *  Local to the coach zone — not a global primitive, since this exact
 *  square-icon-tile pattern isn't used anywhere else yet. */
function IconActionTile({
  icon,
  label,
  onPress,
}: {
  icon: string;
  label: string;
  onPress: () => void;
}) {
  return (
    <Card onPress={onPress} style={{ flex: 1, paddingHorizontal: 6 }}>
      <View className="items-center" style={{ minHeight: MIN_TOUCH_TARGET }}>
        <Text className="text-xl">{icon}</Text>
        <Text
          className="mt-1 text-center font-sans text-[11px] font-medium text-foreground"
          numberOfLines={1}
        >
          {label}
        </Text>
      </View>
    </Card>
  );
}

export default function ClientDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const clientId = id ?? "";
  const router = useRouter();
  const toast = useToast();
  const month = currentMonthKey();
  const monthParam = `${month}-01`;
  const [messagesOpen, setMessagesOpen] = useState(false);
  const [messageDraft, setMessageDraft] = useState("");
  const [exporting, setExporting] = useState<"snapshot" | "compliance" | null>(null);
  // "More" disclosure — session-prep signal (header, alerts, AI brief,
  // budget summary, last note, quick actions) stays visible; everything
  // else (top categories, recent transactions, sponsored seat, workflows,
  // exports) collapses behind this so the screen isn't ten stacked cards.
  const [moreOpen, setMoreOpen] = useState(false);
  // Confirmation gate for adding a BILLABLE (overage) seat — adding a seat
  // within the included allotment, and any revoke, skip it. Mirrors the web
  // SponsorshipPanel's confirm step. Also drives the confirm ActionSheet.
  const [confirmingSeat, setConfirmingSeat] = useState(false);

  const exportPdf = async (kind: "snapshot" | "compliance") => {
    if (exporting) return;
    setExporting(kind);
    try {
      const url =
        kind === "snapshot"
          ? api.coach.snapshotPdfUrl(clientId)
          : api.coach.complianceExportUrl(clientId);
      await sharePdf(url, `compound-${kind}-${clientId.slice(0, 8)}.pdf`);
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setExporting(null);
    }
  };

  const detail = useQuery({
    queryKey: queryKeys.coach.clients.detail(clientId),
    queryFn: () => api.coach.getClient(clientId),
    enabled: clientId.length > 0,
    staleTime: 5 * 60 * 1000,
  });
  const budget = useQuery({
    queryKey: queryKeys.coach.clients.budget(clientId, month),
    queryFn: () => api.coach.getClientBudget(clientId, monthParam),
    enabled: clientId.length > 0,
    staleTime: 5 * 60 * 1000,
  });
  const categoriesQuery = useQuery({
    queryKey: queryKeys.coach.clients.categories(clientId),
    queryFn: () => api.coach.getClientCategories(clientId),
    enabled: clientId.length > 0,
    staleTime: 10 * 60 * 1000,
  });
  const recentTxns = useQuery({
    queryKey: queryKeys.coach.clients.transactions(clientId, { recent: 5 }),
    queryFn: () => api.coach.getClientTransactions(clientId, { limit: 5 }),
    enabled: clientId.length > 0,
    staleTime: 2 * 60 * 1000,
  });
  const messages = useQuery({
    queryKey: queryKeys.coach.clientMessages(clientId),
    queryFn: () => api.coach.clientMessages(clientId),
    enabled: clientId.length > 0 && messagesOpen,
    staleTime: 60 * 1000,
  });

  const sendMessage = useMutation({
    mutationFn: (body: string) => api.coach.sendClientMessage(clientId, body),
    onSuccess: () => {
      setMessageDraft("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.coach.clientMessages(clientId) });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  // Sponsor / stop sponsoring this client's consumer subscription
  // (sponsored seats, 2026-06-12). trackEvent is server-side on this path.
  const toggleSponsorship = useMutation({
    mutationFn: (sponsor: boolean) =>
      sponsor ? api.coach.sponsorClient(clientId) : api.coach.revokeSponsorship(clientId),
    onSuccess: (_res, sponsor) => {
      setConfirmingSeat(false);
      const seatUsage = detail.data?.seatUsage;
      const wasOverage =
        sponsor && !!seatUsage && seatUsage.activeSeats + 1 > seatUsage.includedSeats;
      toast.show({
        message: sponsor
          ? wasOverage
            ? `Seat added to your subscription — $${seatUsage!.overageUnitUsd}/mo, prorated to today.`
            : "Seat sponsored — this client's subscription is covered by your plan."
          : "Sponsorship ended. They keep access for 14 days.",
        variant: "success",
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.coach.clients.detail(clientId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.coach.seats });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  // Dismiss the "client changed their method — review recommended" banner
  // (Sprint 5; clears methodChangedAt on the roster + detail).
  const acknowledgeMethodChange = useMutation({
    mutationFn: () => api.coach.acknowledgeMethodChange(clientId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.coach.clients.detail(clientId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.coach.clients.all });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  // The CLIENT's categories (per-user ids — the coach's own list can never
  // resolve them; see /api/coach/clients/[clientId]/categories).
  const catById = useMemo(
    () => new Map((categoriesQuery.data?.categories ?? []).map((c) => [c.id, c])),
    [categoriesQuery.data],
  );

  const topCategories = useMemo(() => {
    const rows = budget.data?.budgets ?? [];
    return [...rows]
      .sort((a, b) => b.spentCents - a.spentCents)
      .slice(0, 5)
      .map((b) => ({
        categoryId: b.categoryId,
        name: catById.get(b.categoryId)?.name ?? "Category",
        icon: catById.get(b.categoryId)?.icon ?? null,
        spentCents: b.spentCents,
        budgetedCents: b.amountCents + b.rolloverCents,
        previousMonthSpentCents: b.previousMonthSpentCents,
      }));
  }, [budget.data, catById]);

  const totalSpent = (budget.data?.budgets ?? []).reduce((s, b) => s + b.spentCents, 0);
  const totalBudgeted = (budget.data?.budgets ?? []).reduce(
    (s, b) => s + b.amountCents + b.rolloverCents,
    0,
  );

  const client = detail.data?.client ?? null;
  const latestNote = detail.data?.latestNote ?? null;

  return (
    <Screen>
      <Header title={client?.fullName ?? "Client"} />
      {detail.isLoading ? (
        <ClientDetailSkeleton />
      ) : detail.isError || !client ? (
        <ErrorState onRetry={() => void detail.refetch()} />
      ) : (
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
          refreshControl={
            <RefreshControl
              refreshing={detail.isRefetching}
              onRefresh={() => {
                void detail.refetch();
                void budget.refetch();
                void recentTxns.refetch();
              }}
              tintColor={colors.primary}
            />
          }
        >
          {/* Client header */}
          <Card style={{ marginBottom: 12 }}>
            <View className="flex-row items-center gap-3">
              <View
                className="items-center justify-center rounded-full"
                style={{ width: 56, height: 56, backgroundColor: colors.primary }}
              >
                <Text className="font-sans text-lg font-semibold text-white">
                  {clientInitials(client.fullName)}
                </Text>
              </View>
              <View className="flex-1">
                <Text className="font-sans text-lg font-semibold text-foreground" numberOfLines={1}>
                  {client.fullName ?? "Client"}
                </Text>
                <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
                  Coaching since {formatDate(client.connectedAt)}
                </Text>
                <View className="mt-1.5">
                  <Badge
                    label={HEALTH_BADGE[client.budgetHealth]?.label ?? client.budgetHealth}
                    variant={HEALTH_BADGE[client.budgetHealth]?.variant ?? "default"}
                  />
                </View>
              </View>
            </View>
          </Card>

          {/* Alerts — bank reauth / method change (session-prep signal,
              kept visible rather than buried in the header card). */}
          {client.plaidStatus === "needs_reauth" ? (
            <View className="mb-3">
              <InlineAlert
                variant="warning"
                icon="⚠️"
                message="Client's bank connection needs attention — remind them to reconnect."
              />
            </View>
          ) : null}
          {client.methodChangedAt ? (
            <View className="mb-3">
              <InlineAlert
                variant="warning"
                message={`This client changed their budget method on ${formatDate(client.methodChangedAt)} — a check-in is recommended.`}
                action={{
                  label: acknowledgeMethodChange.isPending ? "Dismissing…" : "Got it — dismiss",
                  onPress: () => {
                    if (!acknowledgeMethodChange.isPending) acknowledgeMethodChange.mutate();
                  },
                }}
              />
            </View>
          ) : null}

          {/* AI pre-session brief (4h server cache; refresh regenerates) */}
          <SessionBriefCard clientId={clientId} />

          {/* This month summary (read-only) */}
          <Card style={{ marginBottom: 12 }}>
            <Text className="font-sans text-xs font-semibold uppercase text-muted-foreground">
              Client&apos;s budget this month · {monthLabel(month)}
            </Text>
            {budget.isLoading ? (
              <View className="mt-3 gap-2">
                <Skeleton width="60%" height={22} />
                <Skeleton width="40%" height={12} />
              </View>
            ) : budget.isError ? (
              <Text className="mt-2 font-sans text-sm text-muted-foreground">
                Couldn&apos;t load this client&apos;s budget. Pull to retry.
              </Text>
            ) : (
              <>
                <Text className="mt-2 font-sans text-2xl font-bold text-foreground">
                  {formatCurrency(totalSpent)}
                  <Text className="font-sans text-sm font-normal text-muted-foreground">
                    {"  "}of {formatCurrency(totalBudgeted)} budgeted
                  </Text>
                </Text>
                <Text
                  className="mt-1 font-sans text-sm font-semibold"
                  style={{
                    color: totalSpent <= totalBudgeted ? colors.primary : colors.danger,
                  }}
                >
                  {Math.round(calcPercentUsed(totalSpent, totalBudgeted))}% of budget used
                </Text>
              </>
            )}
          </Card>

          {/* Last session note preview */}
          <Card style={{ marginBottom: 12 }}>
            <View className="flex-row items-center justify-between">
              <Text className="font-sans text-base font-semibold text-foreground">
                Last session note
              </Text>
              {latestNote ? (
                <Badge label={formatDate(latestNote.sessionDate)} variant="info" />
              ) : null}
            </View>
            {latestNote ? (
              <Text className="mt-2 font-sans text-sm text-muted-foreground" numberOfLines={3}>
                {latestNote.preview}
              </Text>
            ) : (
              <Text className="mt-2 font-sans text-sm text-muted-foreground">
                No session notes yet — add one after your first session.
              </Text>
            )}
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push(`/(coach)/clients/${clientId}/notes`)}
              className="mt-2 active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
            >
              <Text className="font-sans text-sm font-semibold text-primary">
                View all notes →
              </Text>
            </Pressable>
          </Card>

          {/* Quick actions */}
          <View className="mb-3 flex-row gap-2">
            {(
              [
                {
                  icon: "📝",
                  label: "Add Note",
                  onPress: () =>
                    router.push({
                      pathname: "/(coach)/clients/[id]/notes",
                      params: { id: clientId, newNote: "1" },
                    }),
                },
                {
                  icon: "💰",
                  label: "Full Budget",
                  onPress: () => router.push(`/(coach)/clients/${clientId}/budget`),
                },
                {
                  icon: "🧾",
                  label: "Transactions",
                  onPress: () => router.push(`/(coach)/clients/${clientId}/transactions`),
                },
                { icon: "💬", label: "Message", onPress: () => setMessagesOpen(true) },
              ] as const
            ).map((a) => (
              <IconActionTile key={a.label} icon={a.icon} label={a.label} onPress={a.onPress} />
            ))}
          </View>

          {/* More — top categories, recent transactions, sponsored seat,
              workflows, exports. Collapsed by default so the session-prep
              content above is the whole screen at a glance. */}
          <Card onPress={() => setMoreOpen((v) => !v)} style={{ marginBottom: 12 }}>
            <View className="flex-row items-center justify-between">
              <Text className="font-sans text-base font-semibold text-foreground">
                {moreOpen ? "Show less" : "More"}
              </Text>
              <Text className="font-sans text-lg text-muted-foreground">
                {moreOpen ? "⌄" : "›"}
              </Text>
            </View>
          </Card>

          {moreOpen ? (
            <>
              {/* Top categories */}
              <View className="mb-3">
                <View className="mb-2 flex-row items-center justify-between">
                  <Text className="font-sans text-base font-semibold text-foreground">
                    Top budget categories
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => router.push(`/(coach)/clients/${clientId}/budget`)}
                    className="items-center justify-center active:opacity-70"
                    style={{ minHeight: MIN_TOUCH_TARGET }}
                  >
                    <Text className="font-sans text-sm font-semibold text-primary">
                      View full budget →
                    </Text>
                  </Pressable>
                </View>
                {budget.isLoading ? (
                  <View className="flex-row gap-3">
                    {[0, 1].map((i) => (
                      <BudgetCategoryCardSkeleton key={i} variant="compact" delay={i * 80} />
                    ))}
                  </View>
                ) : topCategories.length === 0 ? (
                  <Card>
                    <Text className="font-sans text-sm text-muted-foreground">
                      This client hasn&apos;t set up a budget yet.
                    </Text>
                  </Card>
                ) : (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                    {topCategories.map((c) => (
                      <CategoryCard
                        key={c.categoryId}
                        variant="compact"
                        category={c}
                        readOnly
                        onPress={() => router.push(`/(coach)/clients/${clientId}/budget`)}
                      />
                    ))}
                  </ScrollView>
                )}
              </View>

              {/* Recent transactions (read-only) */}
              <View className="mb-3">
                <View className="mb-2 flex-row items-center justify-between">
                  <Text className="font-sans text-base font-semibold text-foreground">
                    Recent transactions
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => router.push(`/(coach)/clients/${clientId}/transactions`)}
                    className="items-center justify-center active:opacity-70"
                    style={{ minHeight: MIN_TOUCH_TARGET }}
                  >
                    <Text className="font-sans text-sm font-semibold text-primary">View all →</Text>
                  </Pressable>
                </View>
                <Card style={{ paddingHorizontal: 0, paddingVertical: 4 }}>
                  {recentTxns.isLoading ? (
                    <>
                      <TransactionRowSkeleton />
                      <TransactionRowSkeleton delay={80} />
                      <TransactionRowSkeleton delay={160} />
                    </>
                  ) : (recentTxns.data?.transactions.length ?? 0) === 0 ? (
                    <Text className="px-4 py-4 font-sans text-sm text-muted-foreground">
                      No transactions yet.
                    </Text>
                  ) : (
                    recentTxns.data?.transactions.map((t) => (
                      <TransactionRow
                        key={t.id}
                        transaction={t}
                        categoryName={t.categoryId ? (catById.get(t.categoryId)?.name ?? null) : null}
                        categoryIcon={t.categoryId ? (catById.get(t.categoryId)?.icon ?? null) : null}
                        categoryColor={t.categoryId ? (catById.get(t.categoryId)?.color ?? null) : null}
                      />
                    ))
                  )}
                </Card>
              </View>

              {/* Sponsored seat (2026-06-12 repricing) — covers this client's
                  consumer subscription with one of the coach plan's seats.
                  Fields are optional on the wire: hide entirely on old servers. */}
              {detail.data?.seatUsage && (
                <Card style={{ marginBottom: 12 }}>
                  <View className="flex-row items-center justify-between">
                    <Text className="font-sans text-base font-semibold text-foreground">
                      Sponsored seat
                    </Text>
                    <Badge
                      label={detail.data.sponsoredSeat ? "Covered by you" : "Client pays"}
                      variant={detail.data.sponsoredSeat ? "success" : "default"}
                    />
                  </View>
                  <Text className="font-sans text-sm text-muted-foreground mt-1">
                    {detail.data.sponsoredSeat
                      ? "This client's subscription is covered by your plan. Ending it gives them a 14-day grace period."
                      : `Cover this client's subscription with one of your seats (${detail.data.seatUsage.activeSeats} of ${detail.data.seatUsage.includedSeats} included used).`}
                  </Text>
                  {(() => {
                    const seatUsage = detail.data.seatUsage;
                    const sponsored = !!detail.data.sponsoredSeat;
                    const overWouldBill =
                      !sponsored && seatUsage.activeSeats + 1 > seatUsage.includedSeats;

                    return (
                      <>
                        {overWouldBill ? (
                          <Text className="font-sans text-xs text-muted-foreground mt-1">
                            Included seats are full — this adds a seat at ${seatUsage.overageUnitUsd}/mo
                            to your subscription (no separate checkout).
                          </Text>
                        ) : null}
                        <View style={{ marginTop: 10 }}>
                          <Button
                            variant={sponsored ? "secondary" : "primary"}
                            loading={toggleSponsorship.isPending}
                            disabled={
                              toggleSponsorship.isPending || (!sponsored && !seatUsage.canSponsorMore)
                            }
                            onPress={() => {
                              if (overWouldBill) {
                                setConfirmingSeat(true);
                                return;
                              }
                              toggleSponsorship.mutate(!sponsored);
                            }}
                          >
                            {sponsored ? "Stop sponsoring" : "Sponsor this client"}
                          </Button>
                        </View>
                      </>
                    );
                  })()}
                </Card>
              )}

              {/* Action items / goal proposals / meeting cadence */}
              <CoachWorkflows clientId={clientId} />

              {/* PDF exports (Browser Rendering on the server; may take a few seconds) */}
              <Card style={{ marginBottom: 12 }}>
                <Text className="font-sans text-base font-semibold text-foreground">Exports</Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void exportPdf("snapshot")}
                  className="mt-1 active:opacity-70"
                  style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
                >
                  <Text className="font-sans text-sm font-semibold text-primary">
                    {exporting === "snapshot" ? "Preparing snapshot…" : "Client snapshot PDF →"}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void exportPdf("compliance")}
                  className="active:opacity-70"
                  style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
                >
                  <Text className="font-sans text-sm font-semibold text-primary">
                    {exporting === "compliance" ? "Preparing export…" : "Compliance export PDF →"}
                  </Text>
                </Pressable>
              </Card>
            </>
          ) : null}
        </ScrollView>
      )}

      {/* Sponsored-seat paid-overage confirmation — ActionSheet idiom (mirrors
          the delete/dismiss confirmations in notes.tsx): clear title with the
          cost statement, one confirm row, automatic Cancel row. Billing logic
          is unchanged — this only replaces the inline-growing confirm card. */}
      <ActionSheet
        isOpen={confirmingSeat}
        onClose={() => setConfirmingSeat(false)}
        title={
          detail.data?.seatUsage
            ? `Add a paid seat at $${detail.data.seatUsage.overageUnitUsd}/mo? This adds it to your existing subscription — no separate checkout. The prorated amount for the rest of this billing period is charged now, then it renews at the new total each month.`
            : undefined
        }
        actions={[
          {
            label: detail.data?.seatUsage
              ? `Add seat · $${detail.data.seatUsage.overageUnitUsd}/mo`
              : "Add seat",
            onPress: () => toggleSponsorship.mutate(true),
          },
        ]}
      />

      {/* Message thread sheet — in-app coach<->client messaging (the platform
          has first-class messaging; client emails are never exposed to the
          API, so there is no mailto path — same Session-2 deviation). */}
      <BottomSheet
        isOpen={messagesOpen}
        onClose={() => setMessagesOpen(false)}
        snapPoints={[0.7, 0.95]}
      >
        <View className="flex-1 px-4">
          <Text className="mb-2 font-sans text-lg font-semibold text-foreground">
            {messages.data?.counterpartyName ?? client?.fullName ?? "Client"}
          </Text>
          <ScrollView className="flex-1">
            {messages.isLoading ? (
              <>
                <TransactionRowSkeleton />
                <TransactionRowSkeleton delay={80} />
              </>
            ) : (messages.data?.messages.length ?? 0) === 0 ? (
              <Text className="py-6 text-center font-sans text-sm text-muted-foreground">
                No messages yet — say hello!
              </Text>
            ) : (
              messages.data?.messages.map((m) => (
                <View
                  key={m.id}
                  className={`mb-2 max-w-[80%] rounded-2xl px-3 py-2 ${m.senderRole === "coach" ? "self-end" : "self-start"}`}
                  style={{
                    backgroundColor: m.senderRole === "coach" ? colors.primary : colors.muted,
                  }}
                >
                  <Text
                    className="font-sans text-sm"
                    style={{ color: m.senderRole === "coach" ? colors.onPrimary : colors.foreground }}
                  >
                    {m.body}
                  </Text>
                </View>
              ))
            )}
          </ScrollView>
          <View className="flex-row items-end gap-2 pb-4 pt-2">
            <View className="flex-1">
              <Input
                value={messageDraft}
                onChangeText={setMessageDraft}
                placeholder="Write a message..."
                multiline
              />
            </View>
            <Button
              size="md"
              loading={sendMessage.isPending}
              disabled={messageDraft.trim().length === 0}
              onPress={() => sendMessage.mutate(messageDraft.trim())}
            >
              Send
            </Button>
          </View>
        </View>
      </BottomSheet>
    </Screen>
  );
}
