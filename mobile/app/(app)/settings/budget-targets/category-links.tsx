import { useState } from "react";
import { Alert, Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { useBudgetMethod } from "@/hooks/useBudgetMethod";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { BottomSheet, Card, EmptyState, ErrorState, SkeletonRow, useToast } from "@/components/ui";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

type MappingMethod = "zero_based" | "fifty_thirty_twenty" | "custom" | "envelope";

const FIFTY_THIRTY_TWENTY_LABELS: Record<string, string> = {
  needs: "Needs",
  wants: "Wants",
  savings: "Savings",
};

/** What a bucket is called in this method's own vocabulary. */
const BUCKET_NOUN: Record<MappingMethod, string> = {
  zero_based: "budget category",
  fifty_thirty_twenty: "bucket",
  custom: "bucket",
  envelope: "envelope",
};

/**
 * Settings → Budget targets → Category links (migration 0098 — the
 * single-dropdown unification; mobile mirror of the web /app/budget
 * CategoryLinksCard). Lists the budget's ledger-category→bucket links,
 * lets the user re-point one, remove one, or add a new one. Household
 * partners may manage links (read-plus-categorize); rows persist under the
 * budget owner server-side.
 */
export default function CategoryLinksScreen() {
  const toast = useToast();
  const { method, methodName, isSetupComplete } = useBudgetMethod();
  // null = closed; "add" = picking the category; otherwise the categoryId
  // whose bucket is being picked.
  const [sheet, setSheet] = useState<null | { mode: "category" } | { mode: "bucket"; categoryId: string; categoryName: string }>(null);

  const mappingMethod: MappingMethod | null =
    method === "zero_based" || method === "fifty_thirty_twenty" || method === "custom" || method === "envelope"
      ? method
      : null;
  const enabled = mappingMethod !== null && isSetupComplete;

  const links = useQuery({
    queryKey: queryKeys.budgetMethod.methodLinks,
    queryFn: () => api.budgetMethod.methodLinks.list(),
    enabled,
  });
  const categories = useQuery({
    queryKey: queryKeys.categories,
    queryFn: api.categories.list,
    staleTime: 5 * 60 * 1000,
    enabled,
  });

  // Bucket options come from the method's summary read (?map=0 — no AI
  // pass), sharing the dashboard's query key (same trick as MethodBucketCard).
  const zeroBased = useQuery({
    queryKey: queryKeys.budgetMethod.zeroBasedSummary,
    queryFn: () => api.budgetMethod.zeroBased.summary(true),
    staleTime: 5 * 60 * 1000,
    enabled: enabled && mappingMethod === "zero_based",
  });
  const envelope = useQuery({
    queryKey: queryKeys.budgetMethod.envelopeSummary,
    queryFn: () => api.budgetMethod.envelope.summary(true),
    staleTime: 5 * 60 * 1000,
    enabled: enabled && mappingMethod === "envelope",
  });
  const custom = useQuery({
    queryKey: queryKeys.budgetMethod.customSummary,
    queryFn: () => api.budgetMethod.custom.summary(true),
    staleTime: 5 * 60 * 1000,
    enabled: enabled && mappingMethod === "custom",
  });

  const create = useMutation({
    mutationFn: ({ categoryId, bucketId }: { categoryId: string; categoryName: string; bucketId: string; bucketName: string }) =>
      api.budgetMethod.methodLinks.create(categoryId, bucketId),
    onSuccess: (data, vars) => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      toast.show({
        message:
          data.backApplied > 0
            ? `Linked — ${data.backApplied} more this month moved to ${vars.bucketName}.`
            : `Linked — picking ${vars.categoryName} now also assigns ${vars.bucketName}.`,
        variant: "success",
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.methodLinks });
      void queryClient.invalidateQueries({ queryKey: ["budget-method"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
    onSettled: () => setSheet(null),
  });

  const remove = useMutation({
    mutationFn: ({ categoryId }: { categoryId: string; categoryName: string }) =>
      api.budgetMethod.methodLinks.remove(categoryId),
    onSuccess: (_data, vars) => {
      toast.show({ message: `Link removed — ${vars.categoryName} no longer auto-assigns.`, variant: "success" });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.methodLinks });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
    onSettled: () => setSheet(null),
  });

  if (!enabled) {
    return (
      <Screen>
        <Header title="Category Links" />
        <Card style={{ marginHorizontal: 16 }}>
          <Text className="font-sans text-sm text-foreground">
            Your budget method doesn&apos;t assign transactions to buckets, so there&apos;s nothing
            to link here.
          </Text>
        </Card>
      </Screen>
    );
  }

  const noun = BUCKET_NOUN[mappingMethod];

  // ALPHABETICAL everywhere (50/30/20's three fixed buckets keep their
  // semantic needs/wants/savings order).
  const alpha = <T extends { name: string }>(xs: T[]) =>
    [...xs].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  let buckets: { id: string; name: string }[] = [];
  switch (mappingMethod) {
    case "zero_based":
      buckets = alpha((zeroBased.data?.categories ?? []).map((c) => ({ id: c.id, name: c.name })));
      break;
    case "envelope":
      buckets = alpha((envelope.data?.envelopes ?? []).map((e) => ({ id: e.id, name: e.name })));
      break;
    case "custom":
      buckets = alpha(
        (custom.data?.buckets ?? []).filter((b) => !b.archived).map((b) => ({ id: b.bucketId, name: b.name })),
      );
      break;
    case "fifty_thirty_twenty":
      buckets = Object.entries(FIFTY_THIRTY_TWENTY_LABELS).map(([id, name]) => ({ id, name }));
      break;
  }
  const bucketById = new Map(buckets.map((b) => [b.id, b.name]));

  const allCats = categories.data?.categories ?? [];
  const catById = new Map(allCats.map((c) => [c.id, c]));
  const linkRows = alpha(
    (links.data?.links ?? []).map((l) => ({
      categoryId: l.categoryId,
      name: catById.get(l.categoryId)?.name ?? "Unknown category",
      icon: catById.get(l.categoryId)?.icon ?? null,
      archived: !!catById.get(l.categoryId)?.archivedAt || !catById.has(l.categoryId),
      targetId: l.targetId,
      targetName: bucketById.get(l.targetId) ?? "Archived",
    })),
  );
  const linkedIds = new Set(linkRows.map((l) => l.categoryId));
  const addableCats = alpha(allCats.filter((c) => !c.archivedAt && !linkedIds.has(c.id)));

  const loading = links.isLoading || categories.isLoading;

  function confirmRemove(categoryId: string, categoryName: string) {
    Alert.alert(
      `Remove the ${categoryName} link?`,
      `New ${categoryName} transactions will stop auto-assigning. Existing transactions keep their ${noun}.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Remove", style: "destructive", onPress: () => remove.mutate({ categoryId, categoryName }) },
      ],
    );
  }

  return (
    <Screen>
      <Header title="Category Links" />
      {links.isError ? (
        <ErrorState onRetry={() => void links.refetch()} />
      ) : (
        <ScrollView contentContainerStyle={{ paddingBottom: 32, paddingHorizontal: 16 }}>
          <Text className="mb-3 font-sans text-sm text-muted-foreground">
            One dropdown instead of two: link a category to a {noun} and setting a
            transaction&apos;s category also assigns the {noun}. You can still override any
            single transaction from its {methodName ?? "budget"} card.
          </Text>

          {loading ? (
            <Card>{[0, 1, 2, 3].map((i) => <SkeletonRow key={i} delay={i * 80} />)}</Card>
          ) : linkRows.length === 0 ? (
            <EmptyState
              icon="🔗"
              title="No links yet"
              body={`Link a category to a ${noun} and picking that category next time auto-assigns it for you.`}
              action={{ label: "Add a link", onPress: () => setSheet({ mode: "category" }) }}
            />
          ) : (
            <Card>
              {linkRows.map((l) => (
                <Pressable
                  key={l.categoryId}
                  accessibilityRole="button"
                  accessibilityLabel={`Change where ${l.name} goes`}
                  onPress={() => setSheet({ mode: "bucket", categoryId: l.categoryId, categoryName: l.name })}
                  className="flex-row items-center justify-between border-b border-border py-3 active:opacity-70"
                  style={{ minHeight: MIN_TOUCH_TARGET }}
                >
                  <Text className="flex-1 font-sans text-base text-foreground" numberOfLines={1}>
                    {l.icon ? `${l.icon} ` : ""}{l.name}
                    {l.archived ? <Text className="text-muted-foreground"> (archived)</Text> : null}
                  </Text>
                  <Text className="ml-2 font-sans text-sm text-muted-foreground" numberOfLines={1}>
                    → {l.targetName}
                  </Text>
                </Pressable>
              ))}
            </Card>
          )}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Add a category link"
            disabled={loading || addableCats.length === 0}
            onPress={() => setSheet({ mode: "category" })}
            className="mt-3 items-center rounded-2xl border border-border py-3 active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET }}
          >
            <Text className="font-sans text-sm font-semibold text-primary">
              {addableCats.length === 0 && !loading ? "All categories linked" : "+ Add link"}
            </Text>
          </Pressable>
        </ScrollView>
      )}

      {/* Step 1 — pick the category to link. */}
      <BottomSheet isOpen={sheet?.mode === "category"} onClose={() => setSheet(null)}>
        <Text className="mb-3 font-sans text-base font-semibold text-foreground">Link a category</Text>
        <ScrollView style={{ maxHeight: 360 }}>
          {addableCats.map((c) => (
            <Pressable
              key={c.id}
              accessibilityRole="button"
              accessibilityLabel={`Link ${c.name}`}
              onPress={() => setSheet({ mode: "bucket", categoryId: c.id, categoryName: c.name })}
              className="border-b border-border py-3 active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET }}
            >
              <Text className="font-sans text-base text-foreground">
                {c.icon ? `${c.icon} ` : ""}{c.name}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      </BottomSheet>

      {/* Step 2 — pick (or change) the bucket; existing links also offer
          removal here. */}
      <BottomSheet isOpen={sheet?.mode === "bucket"} onClose={() => setSheet(null)}>
        {sheet?.mode === "bucket" ? (
          <>
            <Text className="mb-3 font-sans text-base font-semibold text-foreground">
              Put {sheet.categoryName} in…
            </Text>
            <ScrollView style={{ maxHeight: 320 }}>
              {buckets.map((b) => (
                <Pressable
                  key={b.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Put ${sheet.categoryName} in ${b.name}`}
                  disabled={create.isPending}
                  onPress={() =>
                    create.mutate({
                      categoryId: sheet.categoryId,
                      categoryName: sheet.categoryName,
                      bucketId: b.id,
                      bucketName: b.name,
                    })
                  }
                  className="flex-row items-center justify-between border-b border-border py-3 active:opacity-70"
                  style={{ minHeight: MIN_TOUCH_TARGET }}
                >
                  <Text className="font-sans text-base text-foreground">{b.name}</Text>
                  {linkRows.find((l) => l.categoryId === sheet.categoryId)?.targetId === b.id ? (
                    <Text className="font-sans text-sm font-semibold text-primary">✓</Text>
                  ) : null}
                </Pressable>
              ))}
            </ScrollView>
            {linkedIds.has(sheet.categoryId) ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove the ${sheet.categoryName} link`}
                disabled={remove.isPending}
                onPress={() => confirmRemove(sheet.categoryId, sheet.categoryName)}
                className="mt-2 items-center py-3 active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET }}
              >
                <Text className="font-sans text-sm font-semibold text-danger">Remove link</Text>
              </Pressable>
            ) : null}
            <View style={{ height: 8 }} />
          </>
        ) : null}
      </BottomSheet>
    </Screen>
  );
}
