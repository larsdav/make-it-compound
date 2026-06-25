import { useState } from "react";
import { View, Text, Switch } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import { formatCurrency, type HomeValueLinkResponse } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { Button, Input, useToast } from "@/components/ui";
import { PlusBadge, PlusUpsellCard } from "@/components/billing/PlusUpsell";
import { colors } from "@/constants/colors";

/**
 * Home-value (AVM) controls for a manual PROPERTY account, rendered inline under
 * the account row on the accounts screen. Self-contained: fetches its own link
 * state via api.accounts.homeValue.get (the screen's accounts list doesn't carry
 * home-value fields). When the integration is off, the GET 404s and the section
 * renders nothing. Mirrors the web HomeValuePanel; both go through the same REST
 * surface + lib/mutations helpers. See specs/home-value-integration.md.
 */

interface PreviewEstimate {
  valueCents: number;
  rangeLowCents: number | null;
  rangeHighCents: number | null;
}

function providerLabel(id: string | null | undefined): string {
  return id === "rentcast" ? "RentCast" : id ?? "an estimator";
}

function rangeText(low: number | null | undefined, high: number | null | undefined): string | null {
  if (low == null || high == null) return null;
  return `${formatCurrency(low)} – ${formatCurrency(high)}`;
}

export function HomeValueSection({
  accountId,
  currentAddress = null,
}: {
  accountId: string;
  /** Address already on file (plain attribute / prior link). Seeds the address
   *  form so "Change address" + first-time tracking show what's stored. */
  currentAddress?: string | null;
}) {
  const toast = useToast();
  const { planTier } = useCurrentUser();
  const isPlus = planTier === "plus";
  const [showForm, setShowForm] = useState(false);
  const [showPaywall, setShowPaywall] = useState(false);
  const [addr, setAddr] = useState({ line1: "", city: "", state: "", postalCode: "" });
  const [preview, setPreview] = useState<PreviewEstimate | null>(null);

  // Open the address form seeded with whatever's on file. The provider accepts
  // a full address in line1 (the shape the refresh re-sends), so a stored
  // single-line address prefills line1 with city/state/zip left blank.
  function openAddressForm() {
    setPreview(null);
    setAddr({ line1: currentAddress ?? "", city: "", state: "", postalCode: "" });
    setShowForm(true);
  }

  // The integration is gated server-side (404 when off / not an eligible
  // account); don't retry that into a render-blocking error — just hide.
  const link = useQuery<HomeValueLinkResponse>({
    queryKey: queryKeys.accountHomeValue(accountId),
    queryFn: () => api.accounts.homeValue.get(accountId),
    retry: false,
  });

  function invalidate() {
    queryClient.invalidateQueries({ queryKey: queryKeys.accountHomeValue(accountId) });
    queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
    queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
    queryClient.invalidateQueries({ queryKey: queryKeys.netWorth });
  }

  const previewMut = useMutation({
    mutationFn: () => api.accounts.homeValue.preview(addr),
    onSuccess: (res) => setPreview({
      valueCents: res.estimate.valueCents,
      rangeLowCents: res.estimate.rangeLowCents,
      rangeHighCents: res.estimate.rangeHighCents,
    }),
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const linkMut = useMutation({
    mutationFn: () => api.accounts.homeValue.link(accountId, addr),
    onSuccess: () => {
      // Same endpoint links a new address or re-points an existing one.
      toast.show({
        message: link.data?.linked
          ? "Address updated — value re-estimated."
          : "Home value linked — it'll refresh monthly.",
        variant: "success",
      });
      setShowForm(false);
      setPreview(null);
      setAddr({ line1: "", city: "", state: "", postalCode: "" });
      invalidate();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const refreshMut = useMutation({
    mutationFn: () => api.accounts.homeValue.refresh(accountId),
    onSuccess: (res: { skippedDueToOverride?: boolean }) => {
      toast.show({
        message: res?.skippedDueToOverride
          ? "Estimate recorded. Your manual value is kept."
          : "Home value refreshed.",
        variant: "success",
      });
      invalidate();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const settingsMut = useMutation({
    mutationFn: (settings: { autoSync?: boolean; manualOverride?: boolean }) =>
      api.accounts.homeValue.update(accountId, settings),
    onSuccess: () => invalidate(),
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const detachMut = useMutation({
    mutationFn: () => api.accounts.homeValue.detach(accountId),
    onSuccess: () => {
      toast.show({ message: "Stopped tracking home value.", variant: "success" });
      invalidate();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  // Feature off / not eligible / still loading → render nothing.
  if (link.isError || !link.data) return null;
  const state = link.data;
  const busy = previewMut.isPending || linkMut.isPending || refreshMut.isPending
    || settingsMut.isPending || detachMut.isPending;

  // Shared address-entry form — links an unlinked property AND changes the
  // address of an already-linked one (re-link re-estimates the value).
  const addressForm = (submitLabel: string) => (
    <View className="mt-2 border-t border-border pt-3 gap-2">
      <Text className="font-sans text-xs text-muted-foreground">
        Enter the property address for an automated value estimate, refreshed monthly.
      </Text>
      <Input
        label="Street address"
        value={addr.line1}
        onChangeText={(line1) => { setAddr((a) => ({ ...a, line1 })); setPreview(null); }}
        placeholder="123 Main St"
        maxLength={200}
      />
      <View className="flex-row gap-2">
        <View className="flex-1">
          <Input label="City" value={addr.city} onChangeText={(city) => { setAddr((a) => ({ ...a, city })); setPreview(null); }} placeholder="City" maxLength={100} />
        </View>
        <View style={{ width: 72 }}>
          <Input label="State" value={addr.state} onChangeText={(s) => { setAddr((a) => ({ ...a, state: s })); setPreview(null); }} placeholder="TX" maxLength={50} />
        </View>
        <View style={{ width: 88 }}>
          <Input label="ZIP" value={addr.postalCode} onChangeText={(postalCode) => { setAddr((a) => ({ ...a, postalCode })); setPreview(null); }} placeholder="78701" inputMode="numeric" maxLength={20} />
        </View>
      </View>

      {preview ? (
        <View className="rounded-xl border border-border bg-surface px-3 py-2">
          <Text className="font-sans text-sm font-semibold" style={{ color: colors.primary }}>
            {formatCurrency(preview.valueCents)}
          </Text>
          {rangeText(preview.rangeLowCents, preview.rangeHighCents) ? (
            <Text className="font-sans text-[11px] text-muted-foreground">
              Estimated range {rangeText(preview.rangeLowCents, preview.rangeHighCents)}
            </Text>
          ) : null}
        </View>
      ) : null}

      <View className="flex-row gap-2">
        <View className="flex-1">
          {preview ? (
            <Button size="sm" loading={linkMut.isPending} disabled={busy} onPress={() => linkMut.mutate()}>
              {submitLabel}
            </Button>
          ) : (
            <Button
              size="sm"
              loading={previewMut.isPending}
              disabled={busy || addr.line1.trim().length < 3}
              onPress={() => previewMut.mutate()}
            >
              Get Estimate
            </Button>
          )}
        </View>
        <View className="flex-1">
          <Button size="sm" variant="ghost" disabled={busy} onPress={() => { setShowForm(false); setPreview(null); setAddr({ line1: "", city: "", state: "", postalCode: "" }); }}>
            Cancel
          </Button>
        </View>
      </View>
    </View>
  );

  // ── Not linked: offer to start tracking ──────────────────────────────────
  if (!state.linked) {
    // Base tier — automatic valuation is a Plus feature. Mobile has no in-app
    // checkout, so show an informational upsell (manage on web). The property's
    // manual value stays editable on the account row itself.
    if (!isPlus) {
      return (
        <View className="mt-2 border-t border-border pt-2">
          {showPaywall ? (
            <PlusUpsellCard
              title="Automatic home valuation"
              body="Track this home's value automatically with a monthly estimate — included in Compound Plus. Manage your plan on the web."
            />
          ) : (
            <View className="flex-row items-center gap-2">
              <Text
                accessibilityRole="button"
                onPress={() => setShowPaywall(true)}
                className="font-sans text-xs font-medium"
                style={{ color: colors.primary }}
              >
                Track this home&apos;s value automatically
              </Text>
              <PlusBadge />
            </View>
          )}
        </View>
      );
    }
    if (!showForm) {
      return (
        <View className="mt-2 border-t border-border pt-2">
          <Text
            accessibilityRole="button"
            onPress={openAddressForm}
            className="font-sans text-xs font-medium"
            style={{ color: colors.primary }}
          >
            Track this home&apos;s value automatically
          </Text>
        </View>
      );
    }
    return addressForm("Use This Value");
  }

  // ── Linked: value + controls ─────────────────────────────────────────────
  // "Change address" reuses the address form (re-link re-estimates the value).
  if (showForm) return addressForm("Update Address");
  const est = state.latestEstimate ?? null;
  return (
    <View className="mt-2 border-t border-border pt-3 gap-2">
      <View className="flex-row items-center justify-between">
        <Text className="font-sans text-[11px] font-medium" style={{ color: colors.primary }}>
          Auto-valued by {providerLabel(state.provider)}
        </Text>
        <Text
          accessibilityRole="button"
          onPress={() => detachMut.mutate()}
          className="font-sans text-[11px]"
          style={{ color: colors.danger }}
        >
          Stop tracking
        </Text>
      </View>

      {est && rangeText(est.rangeLowCents, est.rangeHighCents) ? (
        <Text className="font-sans text-[11px] text-muted-foreground">
          Estimated range {rangeText(est.rangeLowCents, est.rangeHighCents)}
        </Text>
      ) : null}

      {state.isManualOverride ? (
        <Text className="font-sans text-[11px]" style={{ color: colors.warning }}>
          You&apos;ve set this value manually — estimates are recorded but won&apos;t change the balance.
        </Text>
      ) : null}

      <View className="gap-2">
        <View className="flex-row items-center justify-between">
          <Text className="font-sans text-sm text-foreground">Auto-refresh monthly</Text>
          <Switch
            value={!!state.autoSync}
            disabled={busy}
            onValueChange={(autoSync) => settingsMut.mutate({ autoSync })}
            trackColor={{ true: colors.primary }}
          />
        </View>
        <View className="flex-row items-center justify-between">
          <Text className="font-sans text-sm text-foreground">Keep my manual value</Text>
          <Switch
            value={!!state.isManualOverride}
            disabled={busy}
            onValueChange={(manualOverride) => settingsMut.mutate({ manualOverride })}
            trackColor={{ true: colors.primary }}
          />
        </View>
        <Button size="sm" variant="secondary" loading={refreshMut.isPending} disabled={busy} onPress={() => refreshMut.mutate()}>
          Refresh now
        </Button>
        <Text
          accessibilityRole="button"
          onPress={openAddressForm}
          className="self-start font-sans text-xs font-medium"
          style={{ color: colors.primary }}
        >
          Change address
        </Text>
      </View>
    </View>
  );
}
