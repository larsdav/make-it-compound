import { useCallback, useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency, isLiabilityAccount, type Account } from "@compound/shared";
import { api, ApiError } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { usePlaidLink } from "@/hooks/usePlaidLink";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { TabHeader } from "@/components/layout/TabHeader";
import {
  ActionSheet,
  BottomSheet,
  Button,
  Card,
  CurrencyDisplay,
  CurrencyInput,
  EmptyState,
  ErrorState,
  Input,
  useToast,
  type AccountHealth,
} from "@/components/ui";
import { AccountsSkeleton } from "@/components/skeletons";
import { HomeValueSection } from "@/components/accounts/HomeValueSection";
import { AddHomeSheet } from "@/components/accounts/AddHomeSheet";
import { brand, colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

/** Small brand-safe palette for institution avatar glyph backgrounds — a
 *  stable hash of the institution name picks a color so same-letter banks
 *  (e.g. two "C..." names) render distinctly instead of one identical wash. */
const INSTITUTION_PALETTE = [brand.pine, brand.mint, brand.goldDeep, brand.sage, brand.evergreen] as const;

function institutionColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return INSTITUTION_PALETTE[hash % INSTITUTION_PALETTE.length]!;
}

/** Plaid institution IDs that refuse third-party aggregation by policy.
 *  ins_12 = Fidelity. Surfaced as an explainer, not an error. */
const POLICY_BLOCKED_INSTITUTIONS = new Set(["ins_12"]);

const MANUAL_GROUP = "Manual accounts";

/** Same pick lists as the web AccountsManager. "property" is intentionally
 *  omitted — homes are added via the dedicated "Add a home" sheet (address-first,
 *  auto-tracked), not this generic picker. */
const TYPES = ["depository", "credit", "loan", "investment", "other"] as const;
const SUBTYPES = [
  "checking", "savings", "credit card", "auto", "mortgage",
  "student", "money market", "vehicle", "other",
] as const;

/** Tax buckets (migration 0143, accounts.tax_treatment) — orthogonal to
 *  type/subtype (a "money market" can be taxable or sit inside an IRA).
 *  Drives net-worth tax buckets + identifies the HSA vault's tagged
 *  account(s). Mirrors schemas/domain/account.ts's TAX_TREATMENTS (mobile
 *  can't import server schemas, so the tuple + labels are duplicated here —
 *  same convention as the TYPES/SUBTYPES pick lists above). */
const TAX_TREATMENTS = ["taxable", "traditional", "roth", "hsa", "529", "cash"] as const;
type TaxTreatment = (typeof TAX_TREATMENTS)[number];
const TAX_TREATMENT_LABELS: Record<TaxTreatment, string> = {
  taxable: "Taxable (brokerage)",
  traditional: "Pre-tax retirement (401k, Trad IRA)",
  roth: "Roth",
  hsa: "HSA",
  "529": "529 education",
  cash: "Cash",
};

const TYPE_LABEL: Record<string, string> = {
  depository: "Checking / Savings",
  credit:     "Credit",
  loan:       "Loan",
  investment: "Investment",
  other:      "Other",
};

const DOT_COLOR: Record<AccountHealth, string> = {
  healthy: colors.success,
  stale:   colors.warning,
  reauth:  colors.danger,
};

/** Liabilities subtract from the per-bank balance, mirroring the web group math. */

function timeAgo(iso: string | null): string {
  if (!iso) return "never synced";
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

interface AccountFormState {
  name: string;
  institutionName: string;
  mask: string;
  type: string;
  subtype: string;
  /** Magnitude in cents — `owed` carries the sign. */
  balanceCents: number | null;
  /** Negative balance (amount owed) — the web form's "use negative" hint. */
  owed: boolean;
  availableCents: number | null;
  /** Plain street address (property/home only; ignored server-side otherwise). */
  address: string;
  /** Tax treatment picker: GET /api/accounts doesn't echo the stored value
   *  back (server response has no taxTreatment field), so there's no way to
   *  pre-fill an existing account's current setting. `touched` distinguishes
   *  "user explicitly picked a chip (including 'Not set', which clears it)"
   *  from "never touched" — only a touched selection is sent, so an edit the
   *  user doesn't make never silently wipes out an already-tagged account. */
  taxTreatmentTouched: boolean;
  taxTreatment: string;
}

const DEFAULT_FORM: AccountFormState = {
  name: "",
  institutionName: "",
  mask: "",
  type: "depository",
  subtype: "checking",
  balanceCents: null,
  owed: false,
  availableCents: null,
  address: "",
  taxTreatmentTouched: false,
  taxTreatment: "",
};

function formFromAccount(a: Account): AccountFormState {
  return {
    name: a.name,
    institutionName: a.institutionName ?? "",
    mask: a.mask ?? "",
    type: a.type,
    subtype: a.subtype ?? "other",
    balanceCents: Math.abs(a.currentBalanceCents),
    owed: a.currentBalanceCents < 0,
    availableCents: a.availableBalanceCents,
    address: a.address ?? "",
    // Untouched until the user taps a chip — see the field's doc comment.
    taxTreatmentTouched: false,
    taxTreatment: "",
  };
}

/** Decimal-string form the accounts API expects ("-123.45"). */
function centsToWire(cents: number, owed: boolean): string {
  const signed = owed ? -Math.abs(cents) : Math.abs(cents);
  return (signed / 100).toFixed(2);
}

function SelectChip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      className="items-center justify-center rounded-full px-3"
      style={{
        minHeight: MIN_TOUCH_TARGET - 10,
        backgroundColor: active ? colors.primary : colors.surface,
        borderWidth: 1,
        borderColor: active ? colors.primary : colors.border,
      }}
    >
      <Text className="font-sans text-xs font-medium" style={{ color: active ? colors.onPrimary : colors.foreground }}>
        {label}
      </Text>
    </Pressable>
  );
}

export default function AccountsScreen() {
  const toast = useToast();
  const { highlight } = useLocalSearchParams<{ highlight?: string }>();
  const { openPlaidLink, isOpening } = usePlaidLink();
  const [showFidelityNote, setShowFidelityNote] = useState(false);
  const [disconnectTarget, setDisconnectTarget] = useState<{ itemId: string; name: string } | null>(null);
  // Cross-member household-duplicate soft-block (409 household_duplicate).
  const [dupPrompt, setDupPrompt] = useState<{
    ownerName: string;
    institutionName: string | null;
    publicToken: string;
    institutionId: string | null;
  } | null>(null);

  // Add / edit sheet state
  const [formOpen, setFormOpen] = useState(false);
  // "Add" menu (kind chooser) + dedicated home sheet.
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [homeFormOpen, setHomeFormOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Account | null>(null);
  const [form, setForm] = useState<AccountFormState>(DEFAULT_FORM);
  const [deleteTarget, setDeleteTarget] = useState<Account | null>(null);

  // Full rows (mask, subtype, is_manual, available balance) come from
  // /api/accounts; the dashboard aggregate supplies the server-computed
  // per-account health the status dots + reauth banner need.
  const accounts = useQuery({
    queryKey: queryKeys.accounts,
    queryFn: api.accounts.list,
    staleTime: 15 * 60 * 1000,
  });
  const dashboard = useQuery({
    queryKey: queryKeys.dashboard,
    queryFn: api.mobile.dashboard,
    staleTime: 15 * 60 * 1000,
  });
  const healthById = useMemo(
    () => new Map((dashboard.data?.accounts ?? []).map((a) => [a.id, a.health])),
    [dashboard.data],
  );
  // Orthogonal to health — Plaid's historical backfill still running behind
  // the recent window that's already visible (migration 0142).
  const importingById = useMemo(
    () => new Map((dashboard.data?.accounts ?? []).map((a) => [a.id, a.importingHistory ?? false])),
    [dashboard.data],
  );

  const rows = useMemo(() => accounts.data?.accounts ?? [], [accounts.data]);

  // ── Group by bank (institution), manual accounts last — like web's "Bank" lens.
  const groups = useMemo(() => {
    const byKey = new Map<string, Account[]>();
    for (const a of rows) {
      const key = a.institutionName ?? MANUAL_GROUP;
      const arr = byKey.get(key) ?? [];
      arr.push(a);
      byKey.set(key, arr);
    }
    const entries = [...byKey.entries()];
    entries.sort(([a], [b]) =>
      a === MANUAL_GROUP ? 1 : b === MANUAL_GROUP ? -1 : a.localeCompare(b),
    );
    return entries;
  }, [rows]);

  const invalidateAll = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.accounts }),
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
      queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all }),
      queryClient.invalidateQueries({ queryKey: queryKeys.netWorth }),
    ]);
  }, []);

  // ── Plaid connect / reconnect / disconnect ────────────────────────────────
  const handlePlaidError = useCallback(
    (err: unknown) => {
      const code =
        typeof err === "object" && err !== null && "errorCode" in err
          ? String((err as { errorCode: unknown }).errorCode)
          : null;
      if (code === "INSTITUTION_NOT_SUPPORTED") {
        setShowFidelityNote(true);
        return;
      }
      toast.show({ message: messageForError(err), variant: "error" });
    },
    [toast],
  );

  // Exchange the public token. On a 409 household_duplicate (a household member
  // already connected this exact account) open a confirm prompt instead of
  // erroring — the user can skip (it's already in their shared view) or
  // "Connect anyway", which re-exchanges with confirmDuplicate=true.
  const runExchange = useCallback(
    async (publicToken: string, institutionId: string | null, confirmDuplicate: boolean) => {
      try {
        await api.plaid.exchange({
          publicToken,
          institutionId,
          ...(confirmDuplicate ? { confirmDuplicate: true } : {}),
        });
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        await invalidateAll();
      } catch (err) {
        if (err instanceof ApiError && err.code === "household_duplicate") {
          const dup = (err.body?.duplicate ?? {}) as {
            ownerName?: string;
            institutionName?: string | null;
          };
          setDupPrompt({
            ownerName:       dup.ownerName ?? "A household member",
            institutionName: dup.institutionName ?? null,
            publicToken,
            institutionId,
          });
          return;
        }
        toast.show({ message: messageForError(err), variant: "error" });
      }
    },
    [invalidateAll, toast],
  );

  const connectBank = useCallback(() => {
    void openPlaidLink({
      onSuccess: async ({ publicToken, institutionId }) => {
        if (institutionId && POLICY_BLOCKED_INSTITUTIONS.has(institutionId)) {
          setShowFidelityNote(true);
        }
        await runExchange(publicToken, institutionId, false);
      },
      onError: handlePlaidError,
    });
  }, [openPlaidLink, runExchange, handlePlaidError]);

  const reconnect = useCallback(
    (itemId: string) => {
      void openPlaidLink({
        mode: "reauth",
        itemId,
        onSuccess: async () => {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          await invalidateAll();
        },
        onError: handlePlaidError,
      });
    },
    [openPlaidLink, invalidateAll, handlePlaidError],
  );

  const disconnect = useMutation({
    mutationFn: (itemId: string) => api.plaid.disconnectItem(itemId),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void invalidateAll();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  // ── Manual-account CRUD ──────────────────────────────────────────────────
  const saveAccount = useMutation({
    mutationFn: async () => {
      const body = {
        name: form.name.trim(),
        institutionName: form.institutionName.trim(),
        mask: form.mask.trim(),
        type: form.type,
        subtype: form.subtype,
        currentBalance: centsToWire(form.balanceCents ?? 0, form.owed),
        availableBalance:
          form.availableCents !== null ? centsToWire(form.availableCents, false) : "",
        // Only a property carries an address; harmless for other kinds (the
        // server ignores it unless type=other/subtype=property).
        address: form.address.trim(),
        // Omitted entirely unless the user explicitly touched the picker —
        // see AccountFormState.taxTreatmentTouched's doc comment.
        ...(form.taxTreatmentTouched ? { taxTreatment: form.taxTreatment } : {}),
      };
      if (editTarget) {
        await api.accounts.update(editTarget.id, body);
      } else {
        await api.accounts.create(body);
      }
    },
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({ message: editTarget ? "Account updated" : "Account added", variant: "success" });
      setFormOpen(false);
      setEditTarget(null);
      void invalidateAll();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  // Plaid rows: rename only — a full edit would just be overwritten by the
  // next sync (same rule as web).
  const rename = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      api.accounts.update(id, { name }),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({ message: "Account renamed", variant: "success" });
      setFormOpen(false);
      setEditTarget(null);
      void invalidateAll();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const deleteAccount = useMutation({
    mutationFn: (id: string) => api.accounts.delete(id),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({ message: "Account deleted", variant: "success" });
      setFormOpen(false);
      setEditTarget(null);
      void invalidateAll();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const startAdd = () => {
    setEditTarget(null);
    setForm(DEFAULT_FORM);
    setFormOpen(true);
  };
  const startEdit = (a: Account) => {
    setEditTarget(a);
    setForm(formFromAccount(a));
    setFormOpen(true);
  };

  const isLoading = accounts.isLoading || dashboard.isLoading;

  if (isLoading) {
    return (
      <Screen>
        <TabHeader title="Accounts" />
        <AccountsSkeleton />
      </Screen>
    );
  }
  if (accounts.isError) {
    return (
      <Screen>
        <TabHeader title="Accounts" />
        <ErrorState onRetry={() => void accounts.refetch()} />
      </Screen>
    );
  }

  const editingPlaidRow = editTarget !== null && !editTarget.isManual;
  // A home/property edits as a home-appropriate form (Name + Current value),
  // not the generic type/subtype chips — mirrors the dedicated "Add a home"
  // sheet and the web property edit form (2026-06-25 report). Address is edited
  // in HomeValueSection under the row, not here.
  const editingProperty =
    editTarget !== null && editTarget.isManual && editTarget.type === "other" && editTarget.subtype === "property";

  return (
    <Screen>
      <TabHeader title="Accounts" />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 110 }}
        refreshControl={
          <RefreshControl
            refreshing={accounts.isRefetching}
            onRefresh={() => {
              void accounts.refetch();
              void dashboard.refetch();
            }}
            tintColor={colors.primary}
          />
        }
      >
        {showFidelityNote ? (
          <Card style={{ marginBottom: 12, backgroundColor: colors.muted }}>
            <Text className="font-sans text-sm text-foreground">
              Fidelity doesn&apos;t support third-party connections by policy — this isn&apos;t
              a bug. You can track your Fidelity accounts by entering balances manually.
            </Text>
            <View className="mt-2 self-start">
              <Button variant="ghost" size="sm" onPress={() => setShowFidelityNote(false)}>
                Got it
              </Button>
            </View>
          </Card>
        ) : null}

        {rows.length === 0 ? (
          <EmptyState
            icon="🏦"
            title="No accounts yet"
            body="Connect your bank and Compound pulls balances and transactions automatically — read-only, always. Or add accounts manually."
            action={{ label: "Connect your bank", onPress: connectBank }}
          />
        ) : (
          groups.map(([groupName, accts]) => {
            const groupBalance = accts.reduce(
              (s, a) =>
                isLiabilityAccount(a.type)
                  ? s - Math.abs(a.currentBalanceCents)
                  : s + a.currentBalanceCents,
              0,
            );
            const itemIds = [...new Set(accts.map((a) => a.plaidItemId).filter((v): v is string => !!v))];
            const needsReauth = accts.some((a) => healthById.get(a.id) === "reauth");
            const isImportingGroup = accts.some((a) => importingById.get(a.id));
            // Item-level sync stamp (plaid_items.last_synced_at) — the same
            // field the web accounts page shows. balanceUpdatedAt moves on a
            // different cadence (balance cache) and made mobile disagree
            // with web.
            const lastSynced = accts
              .map((a) => a.lastSyncedAt)
              .filter((v): v is string => !!v)
              .sort()
              .pop() ?? null;
            const isManualGroup = groupName === MANUAL_GROUP;

            return (
              <Card key={groupName} style={{ marginBottom: 12, paddingHorizontal: 0, paddingVertical: 0 }}>
                {/* Group header */}
                <View className="flex-row items-center gap-3 border-b border-border px-4 py-3">
                  <View
                    className="items-center justify-center rounded-xl"
                    style={{
                      width: 36,
                      height: 36,
                      backgroundColor: isManualGroup ? `${colors.primary}1A` : `${institutionColor(groupName)}1A`,
                    }}
                  >
                    <Text
                      className="font-sans text-xs font-bold"
                      style={{ color: isManualGroup ? colors.primary : institutionColor(groupName) }}
                    >
                      {isManualGroup ? "✍️" : groupName.slice(0, 2).toUpperCase()}
                    </Text>
                  </View>
                  <View className="flex-1">
                    <Text className="font-sans text-base font-semibold text-foreground" numberOfLines={1}>
                      {groupName}
                    </Text>
                    {!isManualGroup ? (
                      needsReauth ? (
                        <Text className="font-sans text-xs font-medium" style={{ color: colors.danger }}>
                          Needs reconnection
                        </Text>
                      ) : isImportingGroup ? (
                        <Text className="font-sans text-xs font-medium" style={{ color: colors.primary }}>
                          Importing transaction history…
                        </Text>
                      ) : (
                        <Text className="font-sans text-xs text-muted-foreground">
                          Synced {timeAgo(lastSynced)}
                        </Text>
                      )
                    ) : null}
                  </View>
                  <Text
                    className="font-sans text-sm font-semibold tabular-nums"
                    style={{ color: groupBalance >= 0 ? colors.foreground : colors.danger }}
                  >
                    {groupBalance < 0 ? "-" : ""}
                    {formatCurrency(Math.abs(groupBalance))}
                  </Text>
                </View>

                {/* Reauth call-to-action for the whole connection */}
                {needsReauth && itemIds.length > 0 ? (
                  <View
                    className="mx-4 mt-3 flex-row items-center justify-between rounded-xl px-3 py-2"
                    style={{ backgroundColor: colors.dangerSurface }}
                  >
                    <Text className="flex-1 font-sans text-sm font-medium" style={{ color: colors.danger }}>
                      Reconnect needed — syncing is paused
                    </Text>
                    <Button variant="danger" size="sm" onPress={() => reconnect(itemIds[0]!)}>
                      Reconnect
                    </Button>
                  </View>
                ) : null}

                {/* Account rows */}
                {accts.map((a) => {
                  const health = healthById.get(a.id) ?? "healthy";
                  const highlighted = highlight === a.id;
                  const isProperty = a.isManual && a.type === "other" && a.subtype === "property";
                  return (
                    <View key={a.id}>
                    {/* Row body is display-only (Gap 8) — the whole row used
                        to be one giant edit-Pressable, indistinguishable from
                        a static row. A trailing pencil button is the explicit
                        edit affordance. */}
                    <View
                      className="flex-row items-center gap-3 px-4 py-2.5"
                      style={{
                        minHeight: MIN_TOUCH_TARGET + 8,
                        borderWidth: highlighted ? 2 : 0,
                        borderColor: colors.danger,
                        borderRadius: highlighted ? 12 : 0,
                      }}
                    >
                      <View className="flex-1">
                        <Text className="font-sans text-sm font-medium text-foreground" numberOfLines={1}>
                          {a.name}
                          {a.mask ? <Text className="text-muted-foreground">  ····{a.mask}</Text> : null}
                        </Text>
                        <Text className="font-sans text-xs capitalize text-muted-foreground">
                          {a.subtype ?? TYPE_LABEL[a.type] ?? a.type}
                          {a.isManual ? " · manual" : ""}
                        </Text>
                      </View>
                      <View className="items-end gap-0.5">
                        <CurrencyDisplay amountCents={a.currentBalanceCents} size="sm" />
                        {a.availableBalanceCents != null &&
                        a.availableBalanceCents !== a.currentBalanceCents ? (
                          <Text className="font-sans text-[10px] text-muted-foreground">
                            {formatCurrency(a.availableBalanceCents)} available
                          </Text>
                        ) : null}
                      </View>
                      {!a.isManual ? (
                        <View
                          accessibilityLabel={`Connection ${health}`}
                          style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: DOT_COLOR[health] }}
                        />
                      ) : null}
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Edit ${a.name}`}
                        onPress={() => startEdit(a)}
                        className="items-center justify-center active:opacity-70"
                        style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
                      >
                        <Text className="font-sans text-base" style={{ color: colors.mutedForeground }}>
                          ✎
                        </Text>
                      </Pressable>
                    </View>
                    {isProperty ? (
                      <View className="px-4 pb-2">
                        <HomeValueSection accountId={a.id} currentAddress={a.address ?? null} />
                      </View>
                    ) : null}
                    </View>
                  );
                })}

                {/* Disconnect — one per Plaid connection in this bank group */}
                {itemIds.map((itemId) => (
                  <Pressable
                    key={itemId}
                    accessibilityRole="button"
                    accessibilityLabel={`Disconnect ${groupName}`}
                    onPress={() => setDisconnectTarget({ itemId, name: groupName })}
                    className="items-center justify-center border-t border-border active:opacity-70"
                    style={{ minHeight: MIN_TOUCH_TARGET }}
                  >
                    <Text className="font-sans text-sm font-semibold" style={{ color: colors.danger }}>
                      Disconnect {itemIds.length > 1 ? "connection" : groupName}
                    </Text>
                  </Pressable>
                ))}
              </Card>
            );
          })
        )}
      </ScrollView>

      {/* Sticky action — ONE "Add account" button (was two competing sticky
          buttons) opening a single chooser sheet with every path. */}
      <View className="absolute bottom-3 left-4 right-4">
        <Button onPress={() => setAddMenuOpen(true)} loading={isOpening}>
          Add account
        </Button>
      </View>

      {/* "Add account" chooser — Connect a bank / Home / generic manual. */}
      <ActionSheet
        isOpen={addMenuOpen}
        onClose={() => setAddMenuOpen(false)}
        title="Add an account"
        actions={[
          { label: "🏦  Connect a bank", onPress: () => { setAddMenuOpen(false); connectBank(); } },
          { label: "🏠  Home or property", onPress: () => { setAddMenuOpen(false); setHomeFormOpen(true); } },
          { label: "💵  Bank, card, loan or other (manual)", onPress: () => { setAddMenuOpen(false); startAdd(); } },
        ]}
      />

      {/* Dedicated address-first home flow */}
      <AddHomeSheet
        isOpen={homeFormOpen}
        onClose={() => setHomeFormOpen(false)}
        onAdded={invalidateAll}
      />

      {/* Add / edit sheet */}
      <BottomSheet
        isOpen={formOpen}
        onClose={() => {
          setFormOpen(false);
          setEditTarget(null);
        }}
        snapPoints={[0.8, 0.95]}
      >
        <ScrollView className="flex-1 px-4" keyboardShouldPersistTaps="handled">
          <Text className="mb-3 font-sans text-lg font-semibold text-foreground">
            {editTarget
              ? editingPlaidRow
                ? "Rename account"
                : editingProperty
                  ? "Edit home"
                  : "Edit account"
              : "Add manual account"}
          </Text>

          <Input
            label={editingProperty ? "Name" : "Account name"}
            value={form.name}
            onChangeText={(name) => setForm((f) => ({ ...f, name }))}
            placeholder={editingProperty ? "Primary Residence" : "Chase Checking"}
            maxLength={100}
          />

          {editingPlaidRow ? (
            <Text className="mt-2 font-sans text-xs text-muted-foreground">
              This account syncs from {editTarget?.institutionName ?? "your bank"} — balance and
              type update automatically, so only the display name is editable.
            </Text>
          ) : editingProperty ? (
            <>
              <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">Current value</Text>
              <CurrencyInput
                valueCents={form.balanceCents}
                onChangeCents={(balanceCents) => setForm((f) => ({ ...f, balanceCents }))}
              />
              <View className="mt-3">
                <Input
                  label="Property address (optional)"
                  value={form.address}
                  onChangeText={(address) => setForm((f) => ({ ...f, address }))}
                  placeholder="123 Main St, Austin, TX 78701"
                  maxLength={250}
                />
              </View>
              <Text className="mt-1 font-sans text-xs text-muted-foreground">
                Used for automatic valuation when you turn it on, below the home on the accounts list.
              </Text>
            </>
          ) : (
            <>
              <View className="mt-3">
                <Input
                  label="Institution (optional)"
                  value={form.institutionName}
                  onChangeText={(institutionName) => setForm((f) => ({ ...f, institutionName }))}
                  placeholder="Chase"
                  maxLength={100}
                />
              </View>
              <View className="mt-3">
                <Input
                  label="Last 4 digits (optional)"
                  value={form.mask}
                  onChangeText={(mask) => setForm((f) => ({ ...f, mask: mask.replace(/\D/g, "").slice(0, 4) }))}
                  placeholder="4821"
                  inputMode="numeric"
                  maxLength={4}
                />
              </View>

              <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">Account type</Text>
              <View className="flex-row flex-wrap gap-2">
                {TYPES.map((t) => (
                  <SelectChip
                    key={t}
                    label={TYPE_LABEL[t] ?? t}
                    active={form.type === t}
                    onPress={() =>
                      setForm((f) => ({ ...f, type: t, owed: isLiabilityAccount(t) ? f.owed : false }))
                    }
                  />
                ))}
              </View>

              <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">Subtype</Text>
              <View className="flex-row flex-wrap gap-2">
                {SUBTYPES.map((s) => (
                  <SelectChip
                    key={s}
                    label={s}
                    active={form.subtype === s}
                    onPress={() => setForm((f) => ({ ...f, subtype: s }))}
                  />
                ))}
              </View>

              <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">
                Tax treatment (optional)
              </Text>
              <View className="flex-row flex-wrap gap-2">
                <SelectChip
                  label="Not set"
                  active={form.taxTreatmentTouched && form.taxTreatment === ""}
                  onPress={() => setForm((f) => ({ ...f, taxTreatmentTouched: true, taxTreatment: "" }))}
                />
                {TAX_TREATMENTS.map((tt) => (
                  <SelectChip
                    key={tt}
                    label={TAX_TREATMENT_LABELS[tt]}
                    active={form.taxTreatmentTouched && form.taxTreatment === tt}
                    onPress={() => setForm((f) => ({ ...f, taxTreatmentTouched: true, taxTreatment: tt }))}
                  />
                ))}
              </View>
              <Text className="mt-1 font-sans text-xs text-muted-foreground">
                Used by net-worth tax buckets and the HSA vault. Leave alone to keep the current setting.
              </Text>

              <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">Current balance</Text>
              <CurrencyInput
                valueCents={form.balanceCents}
                onChangeCents={(balanceCents) => setForm((f) => ({ ...f, balanceCents }))}
              />
              <View className="mt-2 flex-row gap-2">
                <SelectChip
                  label="I own this (positive)"
                  active={!form.owed}
                  onPress={() => setForm((f) => ({ ...f, owed: false }))}
                />
                <SelectChip
                  label="I owe this (negative)"
                  active={form.owed}
                  onPress={() => setForm((f) => ({ ...f, owed: true }))}
                />
              </View>
              <Text className="mt-1 font-sans text-xs text-muted-foreground">
                Pick &quot;I owe this&quot; for credit cards and loans so net worth subtracts it.
              </Text>

              <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">
                Available balance (optional)
              </Text>
              <CurrencyInput
                valueCents={form.availableCents}
                onChangeCents={(availableCents) => setForm((f) => ({ ...f, availableCents }))}
                placeholder="Optional"
              />
            </>
          )}

          <View className="mt-5 gap-3 pb-8">
            <Button
              onPress={() => {
                if (editingPlaidRow && editTarget) {
                  rename.mutate({ id: editTarget.id, name: form.name.trim() });
                } else {
                  saveAccount.mutate();
                }
              }}
              loading={saveAccount.isPending || rename.isPending}
              disabled={
                form.name.trim().length === 0 ||
                (!editingPlaidRow && (form.balanceCents === null || form.balanceCents < 0))
              }
            >
              {editTarget ? "Save changes" : "Add account"}
            </Button>
            {editTarget?.isManual ? (
              <Button
                variant="danger"
                onPress={() => setDeleteTarget(editTarget)}
                loading={deleteAccount.isPending}
              >
                Delete account
              </Button>
            ) : null}
          </View>
        </ScrollView>
      </BottomSheet>

      {/* Delete manual account confirmation */}
      <ActionSheet
        isOpen={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title={
          deleteTarget
            ? `Delete "${deleteTarget.name}"? This also removes all of its transactions.`
            : undefined
        }
        actions={[
          {
            label: "Delete Account and Transactions",
            variant: "danger",
            onPress: () => {
              if (deleteTarget) deleteAccount.mutate(deleteTarget.id);
              setDeleteTarget(null);
            },
          },
        ]}
      />

      {/* Household-duplicate soft-block: a member already connected this account */}
      <ActionSheet
        isOpen={dupPrompt !== null}
        onClose={() => setDupPrompt(null)}
        title={
          dupPrompt
            ? `${dupPrompt.ownerName} already connected ${dupPrompt.institutionName ?? "this bank"} to your household — it's already in your shared view, so you don't need to connect it again. You'll keep seeing it while they stay connected and you're both in the household.`
            : undefined
        }
        actions={[
          {
            label: "Connect anyway",
            onPress: () => {
              const p = dupPrompt;
              setDupPrompt(null);
              if (p) void runExchange(p.publicToken, p.institutionId, true);
            },
          },
        ]}
      />

      {/* Disconnect bank confirmation */}
      <ActionSheet
        isOpen={disconnectTarget !== null}
        onClose={() => setDisconnectTarget(null)}
        title={
          disconnectTarget
            ? `Disconnect ${disconnectTarget.name}? New transactions and balances stop syncing; past transactions stay in your history.`
            : undefined
        }
        actions={[
          {
            label: "Disconnect",
            variant: "danger",
            onPress: () => {
              if (disconnectTarget) disconnect.mutate(disconnectTarget.itemId);
              setDisconnectTarget(null);
            },
          },
        ]}
      />
    </Screen>
  );
}
