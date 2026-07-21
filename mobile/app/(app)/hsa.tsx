import { useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useMutation, useQuery } from "@tanstack/react-query";
import { formatCurrency, formatDate, type HsaReimbursable } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import {
  ActionSheet,
  BottomSheet,
  Button,
  Card,
  CurrencyInput,
  DateField,
  EmptyState,
  ErrorState,
  Input,
  useToast,
} from "@/components/ui";
import { PlusUpsellCard } from "@/components/billing/PlusUpsell";
import { HsaVaultSkeleton } from "@/components/skeletons";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

/** "2026-07-15" (device-local, never UTC-shifted) — mirrors the same helper
 *  in transactions/index.tsx and transactions/[id].tsx. */
function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

type Row =
  | { kind: "sectionHeader"; key: string; title: string; count: number }
  | { kind: "claim"; key: string; claim: HsaReimbursable };

/**
 * HSA Vault — the shoebox for qualified medical expenses paid out of pocket,
 * tracked as future tax-free reimbursement claims. Mobile mirror of
 * app/(app)/app/hsa/HsaVaultClient.tsx. Compound Plus feature end to end
 * (402 `plus_required` on base tier) — the PDF reimbursement packet is
 * deliberately web-only (authenticated binary download, same precedent as
 * the tax-receipts zip), so this screen only offers a footnote for it.
 */
export default function HsaVaultScreen() {
  const toast = useToast();
  const { planTier } = useCurrentUser();
  const isPlus = planTier === "plus";

  const [addOpen, setAddOpen] = useState(false);
  const [amountCents, setAmountCents] = useState<number | null>(null);
  const [serviceDate, setServiceDate] = useState(new Date());
  const [provider, setProvider] = useState("");
  const [notes, setNotes] = useState("");
  const [removeTarget, setRemoveTarget] = useState<HsaReimbursable | null>(null);

  const vault = useQuery({
    queryKey: queryKeys.hsaVault,
    queryFn: api.hsa.vault,
    enabled: isPlus,
    staleTime: 60 * 1000,
  });

  function resetAddForm() {
    setAmountCents(null);
    setServiceDate(new Date());
    setProvider("");
    setNotes("");
  }

  const addExpense = useMutation({
    mutationFn: () =>
      api.hsa.createReimbursable({
        amountCents: amountCents ?? 0,
        serviceDate: isoDate(serviceDate),
        provider: provider.trim() || undefined,
        notes: notes.trim() || undefined,
      }),
    onSuccess: () => {
      toast.show({ message: "Expense added to your HSA vault", variant: "success" });
      resetAddForm();
      setAddOpen(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.hsaVault });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const toggleStatus = useMutation({
    mutationFn: (claim: HsaReimbursable) =>
      api.hsa.updateReimbursable(claim.id, {
        status: claim.status === "unreimbursed" ? "reimbursed" : "unreimbursed",
      }),
    onSuccess: (_data, claim) => {
      toast.show({
        message: claim.status === "unreimbursed" ? "Marked reimbursed" : "Marked unreimbursed",
        variant: "success",
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.hsaVault });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const removeClaim = useMutation({
    mutationFn: (id: string) => api.hsa.deleteReimbursable(id),
    onSuccess: () => {
      toast.show({ message: "Removed from your HSA vault", variant: "success" });
      void queryClient.invalidateQueries({ queryKey: queryKeys.hsaVault });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const addButton = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Add expense"
      onPress={() => setAddOpen(true)}
      className="items-center justify-center px-2 active:opacity-70"
      style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
    >
      <Text className="font-sans text-sm font-semibold text-primary">＋ Add</Text>
    </Pressable>
  );

  // Store-safe / login-only (2026-06-24 rule): the HSA vault is a Compound
  // Plus feature end to end — show the informational upsell for base users
  // instead of firing the vault fetch (which would just 402 anyway).
  if (!isPlus) {
    return (
      <Screen>
        <Header title="HSA Vault" />
        <ScrollView contentContainerStyle={{ padding: 16 }}>
          <PlusUpsellCard
            title="HSA Vault Is a Plus Feature"
            body="Track qualified medical expenses you paid out of pocket and reimburse yourself tax-free from your HSA, in any later year, with Compound Plus. Manage your plan on the web."
          />
        </ScrollView>
      </Screen>
    );
  }

  if (vault.isLoading) {
    return (
      <Screen>
        <Header title="HSA Vault" right={addButton} />
        <HsaVaultSkeleton />
      </Screen>
    );
  }
  if (vault.isError || !vault.data) {
    return (
      <Screen>
        <Header title="HSA Vault" right={addButton} />
        <ErrorState onRetry={() => void vault.refetch()} />
      </Screen>
    );
  }

  const data = vault.data;
  const unreimbursed = data.reimbursables.filter((r) => r.status === "unreimbursed");
  const reimbursed = data.reimbursables.filter((r) => r.status === "reimbursed");

  const rows: Row[] = [];
  if (unreimbursed.length > 0) {
    rows.push({ kind: "sectionHeader", key: "hdr-unreimbursed", title: "Unreimbursed", count: unreimbursed.length });
    for (const c of unreimbursed) rows.push({ kind: "claim", key: c.id, claim: c });
  }
  if (reimbursed.length > 0) {
    rows.push({ kind: "sectionHeader", key: "hdr-reimbursed", title: "Reimbursed", count: reimbursed.length });
    for (const c of reimbursed) rows.push({ kind: "claim", key: c.id, claim: c });
  }

  return (
    <Screen>
      <Header title="HSA Vault" right={addButton} />
      <FlashList
        data={rows}
        keyExtractor={(r) => r.key}
        getItemType={(r) => r.kind}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={vault.isRefetching}
            onRefresh={() => void vault.refetch()}
            tintColor={colors.primary}
          />
        }
        ListHeaderComponent={
          <View className="pb-3 pt-2">
            <Card>
              <View className="flex-row flex-wrap gap-4">
                <View style={{ minWidth: 110 }}>
                  <Text className="font-sans text-xs text-muted-foreground">Reimbursable today</Text>
                  <Text className="mt-1 font-sans text-xl font-bold" style={{ color: colors.primary }}>
                    {formatCurrency(data.unreimbursedCents)}
                  </Text>
                </View>
                <View style={{ minWidth: 80 }}>
                  <Text className="font-sans text-xs text-muted-foreground">Open claims</Text>
                  <Text className="mt-1 font-sans text-xl font-bold text-foreground">
                    {data.unreimbursedCount}
                  </Text>
                </View>
                <View style={{ minWidth: 100 }}>
                  <Text className="font-sans text-xs text-muted-foreground">Lifetime reimbursed</Text>
                  <Text className="mt-1 font-sans text-xl font-bold text-foreground">
                    {formatCurrency(data.reimbursedCents)}
                  </Text>
                </View>
              </View>
              {data.hsaAccounts.length > 0 ? (
                <Text className="mt-3 font-sans text-xs text-muted-foreground">
                  Your HSA{data.hsaAccounts.length > 1 ? "s" : ""}:{" "}
                  {data.hsaAccounts
                    .map((a, i) => `${i > 0 ? " · " : ""}${a.name} (${formatCurrency(a.balanceCents)})`)
                    .join("")}
                </Text>
              ) : (
                <Text className="mt-3 font-sans text-xs text-muted-foreground">
                  Tag an account as your HSA from Accounts to see its balance here.
                </Text>
              )}
            </Card>
            {/* PDF packet download is deliberately web-only (authenticated
                binary, same precedent as the tax-receipts zip) — no server
                round trip to build here, just a pointer to the web app. */}
            <Text className="mt-3 text-center font-sans text-xs text-muted-foreground">
              Download the reimbursement packet from the web app.
            </Text>
          </View>
        }
        ListEmptyComponent={
          <EmptyState
            icon="🧾"
            title="No expenses in your vault yet"
            body="Add a manual expense below, or tag a purchase as HSA-reimbursable from its transaction detail page."
            action={{ label: "Add expense", onPress: () => setAddOpen(true) }}
          />
        }
        renderItem={({ item }) => {
          if (item.kind === "sectionHeader") {
            return (
              <Text className="mb-2 mt-1 font-sans text-xs font-bold uppercase tracking-wide text-muted-foreground">
                {item.title} ({item.count})
              </Text>
            );
          }
          const c = item.claim;
          const label = c.provider ?? "this expense";
          return (
            <Card style={{ marginBottom: 8 }}>
              <View className="flex-row items-start justify-between gap-3">
                <View className="flex-1">
                  <Text className="font-sans text-sm font-semibold text-foreground" numberOfLines={1}>
                    {c.provider ?? "Medical expense"}
                  </Text>
                  <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
                    {formatDate(c.serviceDate)}
                    {c.status === "reimbursed" && c.reimbursedAt
                      ? ` · reimbursed ${formatDate(c.reimbursedAt.slice(0, 10))}`
                      : ""}
                  </Text>
                  {c.notes ? (
                    <Text className="mt-1 font-sans text-xs italic text-muted-foreground" numberOfLines={2}>
                      {c.notes}
                    </Text>
                  ) : null}
                </View>
                <View className="items-end">
                  <Text className="font-sans text-sm font-bold text-foreground">
                    {formatCurrency(c.amountCents)}
                  </Text>
                  <View className="mt-1.5 flex-row gap-3">
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        c.status === "unreimbursed" ? `Mark ${label} reimbursed` : `Undo reimbursed status for ${label}`
                      }
                      onPress={() => toggleStatus.mutate(c)}
                      style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
                    >
                      <Text className="font-sans text-xs font-semibold text-primary">
                        {c.status === "unreimbursed" ? "Mark reimbursed" : "Undo"}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Remove ${label}`}
                      onPress={() => setRemoveTarget(c)}
                      style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
                    >
                      <Text className="font-sans text-xs font-semibold text-danger">Remove</Text>
                    </Pressable>
                  </View>
                </View>
              </View>
            </Card>
          );
        }}
      />

      {/* Manual "Add expense" sheet — BottomSheet already renders its own
          <ToastOutlet /> so a toast fired while this is open is still visible. */}
      <BottomSheet
        isOpen={addOpen}
        onClose={() => {
          setAddOpen(false);
          resetAddForm();
        }}
        snapPoints={[0.6, 0.92]}
      >
        <ScrollView className="flex-1 px-4" keyboardShouldPersistTaps="handled">
          <Text className="mb-3 font-sans text-lg font-semibold text-foreground">Add HSA expense</Text>
          <CurrencyInput label="Amount" valueCents={amountCents} onChangeCents={setAmountCents} />
          <View className="mt-3">
            <DateField label="Date of service" value={serviceDate} maximumDate={new Date()} onChange={setServiceDate} />
          </View>
          <View className="mt-3">
            <Input
              label="Provider (optional)"
              value={provider}
              onChangeText={setProvider}
              maxLength={120}
              placeholder="e.g. Riverside Pediatrics"
            />
          </View>
          <View className="mt-3">
            <Input
              label="Notes (optional)"
              value={notes}
              onChangeText={setNotes}
              maxLength={500}
              multiline
              placeholder="What was this for?"
              style={{ minHeight: 72, textAlignVertical: "top", paddingTop: 10 }}
            />
          </View>
          <Text className="mt-3 font-sans text-xs text-muted-foreground">
            Prefer to tag an existing purchase instead? Open that transaction&apos;s detail page and mark it
            HSA-reimbursable from there.
          </Text>
          <View className="mt-5 pb-8">
            <Button
              loading={addExpense.isPending}
              disabled={amountCents === null || amountCents <= 0}
              onPress={() => addExpense.mutate()}
            >
              Add expense
            </Button>
          </View>
        </ScrollView>
      </BottomSheet>

      <ActionSheet
        isOpen={removeTarget !== null}
        onClose={() => setRemoveTarget(null)}
        title={
          removeTarget
            ? `Remove ${removeTarget.provider ?? "this expense"} from your HSA vault? The transaction and any receipt are left untouched.`
            : undefined
        }
        actions={[
          {
            label: "Remove",
            variant: "danger",
            onPress: () => {
              if (removeTarget) removeClaim.mutate(removeTarget.id);
              setRemoveTarget(null);
            },
          },
        ]}
      />
    </Screen>
  );
}
