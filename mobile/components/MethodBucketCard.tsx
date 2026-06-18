import { useState } from "react";
import { Alert, Pressable, ScrollView, Text } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { api } from "../lib/api";
import { queryKeys } from "../constants/queryKeys";
import { queryClient } from "../lib/queryClient";
import { trackEvent } from "../lib/analytics";
import { messageForError } from "../lib/errors/messages";
import { useBudgetMethod } from "../hooks/useBudgetMethod";
import { Badge, BottomSheet, Card, useToast } from "./ui";
import { MIN_TOUCH_TARGET } from "../constants/spacing";

type MappingMethod = "zero_based" | "fifty_thirty_twenty" | "custom" | "envelope";

const FIFTY_THIRTY_TWENTY_LABELS: Record<string, string> = {
  needs: "Needs",
  wants: "Wants",
  savings: "Savings",
};

interface Props {
  transactionId: string;
  /** Current assignment from the transaction payload (optional wire fields —
   *  null/undefined = unmapped or an older server). */
  currentName?: string | null;
  currentId?: string | null;
  /** The transaction's ledger category — fuels the "Always put <category>
   *  in <bucket>" link offer (migration 0098) after a manual assign. */
  categoryId?: string | null;
  categoryName?: string | null;
  /** Merchant name — fuels the "Never auto-categorize <merchant>" action. */
  merchant?: string | null;
}

/**
 * Budget-assignment card on the transaction detail screen (mobile mirror of
 * the web transactions-list MethodBucketChip). Shows which method bucket /
 * category the transaction is assigned to under the viewer's budget method
 * and lets them assign/correct it — manual wins over AI
 * (specs/budget-methods.md). Renders nothing for plan-ahead (inference-only),
 * PYF (no transaction metadata, by design), incomplete setups, or no method.
 *
 * Categories stay the ledger taxonomy underneath — this writes the METHOD
 * mapping layer only. The server writes under the budget owner (Gap 2), so
 * household partners may assign too.
 */
export function MethodBucketCard({ transactionId, currentName, currentId, categoryId, categoryName, merchant }: Props) {
  const toast = useToast();
  const { method, methodName, isSetupComplete } = useBudgetMethod();
  const [sheetOpen, setSheetOpen] = useState(false);
  // Optimistic label so the card updates before the refetch lands.
  const [optimistic, setOptimistic] = useState<{ id: string; name: string } | null>(null);
  // Optimistic "back to unmapped" after a remove (clears the current label).
  const [cleared, setCleared] = useState(false);

  const mappingMethod: MappingMethod | null =
    method === "zero_based" || method === "fifty_thirty_twenty" || method === "custom" || method === "envelope"
      ? method
      : null;
  const enabled = mappingMethod !== null && isSetupComplete;

  // Ledger-category→bucket links (migration 0098): used to skip the "Always
  // put <category> in <bucket>" offer when the link already exists.
  const links = useQuery({
    queryKey: queryKeys.budgetMethod.methodLinks,
    queryFn: () => api.budgetMethod.methodLinks.list(),
    staleTime: 5 * 60 * 1000,
    enabled: enabled && !!categoryId,
  });

  const createLink = useMutation({
    mutationFn: ({ catId, bucketId }: { catId: string; bucketId: string; bucketName: string }) =>
      api.budgetMethod.methodLinks.create(catId, bucketId),
    onSuccess: (data, vars) => {
      toast.show({
        message:
          data.backApplied > 0
            ? `Linked — ${data.backApplied} more this month moved to ${vars.bucketName}.`
            : `Linked — picking that category now also assigns ${vars.bucketName}.`,
        variant: "success",
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.methodLinks });
      void queryClient.invalidateQueries({ queryKey: ["budget-method"] });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  function offerLink(picked: { id: string; name: string }) {
    if (!categoryId || !categoryName) return;
    const existing = links.data?.links.find((l) => l.categoryId === categoryId);
    if (existing?.targetId === picked.id) return;
    Alert.alert(
      `Always put ${categoryName} in ${picked.name}?`,
      `From now on, setting a transaction's category to ${categoryName} also assigns it to ${picked.name} — one dropdown instead of two.`,
      [
        { text: "Not now", style: "cancel" },
        {
          text: "Always",
          onPress: () => createLink.mutate({ catId: categoryId, bucketId: picked.id, bucketName: picked.name }),
        },
      ],
    );
  }

  // Cheap summary read (?map=0 — no AI mapping pass) for the bucket options.
  // Shares the dashboard section's query key, so a cached summary is reused.
  const zeroBased = useQuery({
    queryKey: queryKeys.budgetMethod.zeroBasedSummary,
    queryFn: () => api.budgetMethod.zeroBased.summary(true),
    staleTime: 5 * 60 * 1000,
    enabled: enabled && mappingMethod === "zero_based" && sheetOpen,
  });
  const envelope = useQuery({
    queryKey: queryKeys.budgetMethod.envelopeSummary,
    queryFn: () => api.budgetMethod.envelope.summary(true),
    staleTime: 5 * 60 * 1000,
    enabled: enabled && mappingMethod === "envelope" && sheetOpen,
  });
  const custom = useQuery({
    queryKey: queryKeys.budgetMethod.customSummary,
    queryFn: () => api.budgetMethod.custom.summary(true),
    staleTime: 5 * 60 * 1000,
    enabled: enabled && mappingMethod === "custom" && sheetOpen,
  });

  const assign = useMutation({
    mutationFn: ({ id }: { id: string; name: string }) => {
      switch (mappingMethod) {
        case "zero_based":          return api.budgetMethod.zeroBased.mapTransaction(transactionId, id);
        case "envelope":            return api.budgetMethod.envelope.mapTransaction(transactionId, id);
        case "custom":              return api.budgetMethod.custom.mapTransaction(transactionId, id);
        case "fifty_thirty_twenty": return api.budgetMethod.fiftyThirtyTwenty.mapTransaction(
          transactionId,
          id as "needs" | "wants" | "savings",
        );
        default: throw new Error("no mapping method");
      }
    },
    onMutate: ({ id, name }) => { setCleared(false); setOptimistic({ id, name }); },
    onSuccess: (_data, vars) => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("transaction_categorized", { method: mappingMethod ?? "unknown" });
      void queryClient.invalidateQueries({ queryKey: ["budget-method"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all });
      // Single-dropdown offer (migration 0098): one tap makes the category
      // picker carry this assignment from now on.
      offerLink(vars);
    },
    onError: (err) => {
      setOptimistic(null);
      toast.show({ message: messageForError(err), variant: "error" });
    },
    onSettled: () => setSheetOpen(false),
  });

  // Remove the envelope mapping entirely (back to the "needs an envelope"
  // queue). Envelope only — the other methods have no DELETE mapping route.
  const remove = useMutation({
    mutationFn: () => api.budgetMethod.envelope.unmapTransaction(transactionId),
    onMutate: () => { setOptimistic(null); setCleared(true); },
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      void queryClient.invalidateQueries({ queryKey: ["budget-method"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all });
    },
    onError: (err) => {
      setCleared(false);
      toast.show({ message: messageForError(err), variant: "error" });
    },
    onSettled: () => setSheetOpen(false),
  });

  // "Never auto-categorize this merchant" — adds it to the abstain list so it
  // always lands in manual review instead of being guessed (migration 0105).
  const neverAutoMap = useMutation({
    mutationFn: () => api.merchantAutomap.set(merchant ?? "", true),
    onSuccess: (data) => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      queryClient.setQueryData(queryKeys.merchantAutomap, data);
      toast.show({
        message: `Won't auto-categorize ${merchant} — you'll assign it each time`,
        variant: "success",
      });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
    onSettled: () => setSheetOpen(false),
  });

  if (!enabled) return null;

  let options: { id: string; name: string }[] = [];
  let optionsLoading = false;
  switch (mappingMethod) {
    case "zero_based":
      options = (zeroBased.data?.categories ?? []).map((c) => ({ id: c.id, name: c.name }));
      optionsLoading = zeroBased.isLoading;
      break;
    case "envelope":
      options = (envelope.data?.envelopes ?? []).map((e) => ({ id: e.id, name: e.name }));
      optionsLoading = envelope.isLoading;
      break;
    case "custom":
      options = (custom.data?.buckets ?? [])
        .filter((b) => !b.archived)
        .map((b) => ({ id: b.bucketId, name: b.name }));
      optionsLoading = custom.isLoading;
      break;
    case "fifty_thirty_twenty":
      options = Object.entries(FIFTY_THIRTY_TWENTY_LABELS).map(([id, name]) => ({ id, name }));
      break;
  }
  // Dynamic, user-named lists render ALPHABETICALLY (every picker in the app
  // lists A-Z); 50/30/20 keeps its semantic needs/wants/savings order.
  if (mappingMethod !== "fifty_thirty_twenty") {
    options = [...options].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
  }

  const shownId = cleared ? null : (optimistic?.id ?? currentId ?? null);
  const shownName = cleared ? null : (optimistic?.name ?? currentName ?? null);
  const canRemove = mappingMethod === "envelope" && shownId !== null;
  const busy = assign.isPending || remove.isPending;

  return (
    <>
      <Card style={{ marginBottom: 12 }}>
        <Text className="font-sans text-xs text-muted-foreground">
          Budget assignment{methodName ? ` (${methodName})` : ""}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Change budget assignment"
          onPress={() => setSheetOpen(true)}
          disabled={busy}
          className="mt-2 flex-row items-center justify-between active:opacity-70"
          style={{ minHeight: MIN_TOUCH_TARGET }}
        >
          <Badge
            label={shownName ?? "Not assigned yet"}
            variant={shownName ? "success" : "warning"}
            size="md"
          />
          <Text className="font-sans text-sm font-semibold text-primary">
            {shownName ? "Change" : "Assign"}
          </Text>
        </Pressable>
      </Card>

      <BottomSheet isOpen={sheetOpen} onClose={() => setSheetOpen(false)}>
        <Text className="mb-3 font-sans text-base font-semibold text-foreground">
          Assign to{methodName ? ` a ${methodName} bucket` : "…"}
        </Text>
        {optionsLoading ? (
          <Text className="py-4 font-sans text-sm text-muted-foreground">Loading…</Text>
        ) : options.length === 0 ? (
          <Text className="py-4 font-sans text-sm text-muted-foreground">
            No buckets available yet.
          </Text>
        ) : (
          <ScrollView style={{ flex: 1 }}>
            {options.map((o) => (
              <Pressable
                key={o.id}
                accessibilityRole="button"
                accessibilityLabel={`Assign to ${o.name}`}
                disabled={busy}
                onPress={() => assign.mutate(o)}
                className="flex-row items-center justify-between border-b border-border py-3 active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET }}
              >
                <Text className="font-sans text-base text-foreground">{o.name}</Text>
                {o.id === shownId ? (
                  <Text className="font-sans text-sm font-semibold text-primary">✓</Text>
                ) : null}
              </Pressable>
            ))}
            {canRemove ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Remove from budget"
                disabled={busy}
                onPress={() => remove.mutate()}
                className="flex-row items-center py-3 active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET }}
              >
                <Text className="font-sans text-base font-semibold text-danger">
                  Remove from budget
                </Text>
              </Pressable>
            ) : null}
            {merchant ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Never auto-categorize ${merchant}`}
                disabled={busy || neverAutoMap.isPending}
                onPress={() => neverAutoMap.mutate()}
                className="py-3 active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET }}
              >
                <Text className="font-sans text-base font-medium text-muted-foreground">
                  Never auto-categorize {merchant}
                </Text>
              </Pressable>
            ) : null}
          </ScrollView>
        )}
      </BottomSheet>
    </>
  );
}
