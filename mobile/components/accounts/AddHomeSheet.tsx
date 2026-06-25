import { useState } from "react";
import { View, Text, ScrollView } from "react-native";
import { useMutation } from "@tanstack/react-query";
import { formatCurrency } from "@compound/shared";
import { api } from "@/lib/api";
import { messageForError } from "@/lib/errors/messages";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { BottomSheet, Button, Input, CurrencyInput, useToast } from "@/components/ui";
import { PlusBadge, PlusUpsellCard } from "@/components/billing/PlusUpsell";
import { colors } from "@/constants/colors";

/**
 * Dedicated "Add a home" sheet — the mobile mirror of the web AddHomeForm and
 * the first-class entry point for real estate (the generic add form no longer
 * offers a Property subtype). Address-first: estimate the value, then create the
 * property account + enable auto-tracking. Falls back to a manual value when the
 * address can't be valued or the AVM feature is off. Uses the existing REST
 * endpoints (create + home-value link) — no new server surface.
 */

interface PreviewEstimate {
  valueCents: number;
  rangeLowCents: number | null;
  rangeHighCents: number | null;
}

function rangeText(low: number | null, high: number | null): string | null {
  if (low == null || high == null) return null;
  return `${formatCurrency(low)} – ${formatCurrency(high)}`;
}

export function AddHomeSheet({
  isOpen,
  onClose,
  onAdded,
}: {
  isOpen: boolean;
  onClose: () => void;
  onAdded: () => void | Promise<void>;
}) {
  const toast = useToast();
  const { planTier } = useCurrentUser();
  // Automatic valuation (AVM) is a Compound Plus feature — base users get the
  // manual-value path plus an informational upsell on the auto-estimate toggle.
  const isPlus = planTier === "plus";
  const [name, setName] = useState("Home");
  const [addr, setAddr] = useState({ line1: "", city: "", state: "", postalCode: "" });
  const [preview, setPreview] = useState<PreviewEstimate | null>(null);
  const [manual, setManual] = useState(!isPlus);
  const [showPaywall, setShowPaywall] = useState(false);
  const [manualCents, setManualCents] = useState<number | null>(null);
  // Optional plain address stored on a manual home (editable later from the
  // home edit form); independent of AVM auto-valuation.
  const [manualAddress, setManualAddress] = useState("");

  function reset() {
    setName("Home");
    setAddr({ line1: "", city: "", state: "", postalCode: "" });
    setPreview(null);
    setManual(!isPlus);
    setShowPaywall(false);
    setManualCents(null);
    setManualAddress("");
  }
  function close() { reset(); onClose(); }

  const previewMut = useMutation({
    mutationFn: () => api.accounts.homeValue.preview(addr),
    onSuccess: (res) => setPreview({
      valueCents: res.estimate.valueCents,
      rangeLowCents: res.estimate.rangeLowCents,
      rangeHighCents: res.estimate.rangeHighCents,
    }),
    // No toast here: this sheet is a native Modal and the root Toast renders
    // BEHIND it (invisible). Errors surface inline below the action instead —
    // see errorText. Success closes the sheet, so its toast shows fine.
  });

  // Create the property account seeded with the estimate, then enable tracking.
  const addTrackedMut = useMutation({
    mutationFn: async () => {
      const valueDollars = preview ? (preview.valueCents / 100).toFixed(2) : "0";
      const created = await api.accounts.create({
        name: name.trim(),
        type: "other",
        subtype: "property",
        currentBalance: valueDollars,
      });
      await api.accounts.homeValue.link(created.id, addr);
    },
    onSuccess: async () => {
      toast.show({ message: "Home added — its value refreshes monthly.", variant: "success" });
      await onAdded();
      close();
    },
    // Inline error (sheet is a Modal, see previewMut note).
  });

  const addManualMut = useMutation({
    mutationFn: () => api.accounts.create({
      name: name.trim(),
      type: "other",
      subtype: "property",
      currentBalance: ((manualCents ?? 0) / 100).toFixed(2),
      address: manualAddress.trim(),
    }),
    onSuccess: async () => {
      toast.show({ message: "Home added.", variant: "success" });
      await onAdded();
      close();
    },
    // Inline error (sheet is a Modal, see previewMut note).
  });

  const busy = previewMut.isPending || addTrackedMut.isPending || addManualMut.isPending;

  // Surface whichever mutation last failed, inline inside the sheet. A toast
  // would render behind this Modal and read as "nothing happened".
  const failedMut = previewMut.error ?? addTrackedMut.error ?? addManualMut.error;
  const errorText = failedMut ? messageForError(failedMut) : null;

  return (
    <BottomSheet isOpen={isOpen} onClose={close} snapPoints={[0.7, 0.92]}>
      <ScrollView className="flex-1 px-4" keyboardShouldPersistTaps="handled">
        <Text className="mb-3 font-sans text-lg font-semibold text-foreground">Add a Home or Property</Text>

        <Input label="Name" value={name} onChangeText={setName} placeholder="Primary Residence" maxLength={100} />

        {!manual ? (
          <>
            <View className="mt-3">
              <Input
                label="Street address"
                value={addr.line1}
                onChangeText={(line1) => { setAddr((a) => ({ ...a, line1 })); setPreview(null); }}
                placeholder="123 Main St"
                maxLength={200}
              />
            </View>
            <View className="mt-3 flex-row gap-2">
              <View className="flex-1">
                <Input label="City" value={addr.city} onChangeText={(city) => { setAddr((a) => ({ ...a, city })); setPreview(null); }} placeholder="City" maxLength={100} />
              </View>
              <View style={{ width: 80 }}>
                <Input label="State" value={addr.state} onChangeText={(state) => { setAddr((a) => ({ ...a, state })); setPreview(null); }} placeholder="TX" maxLength={50} />
              </View>
              <View style={{ width: 96 }}>
                <Input label="ZIP" value={addr.postalCode} onChangeText={(postalCode) => { setAddr((a) => ({ ...a, postalCode })); setPreview(null); }} placeholder="78701" inputMode="numeric" maxLength={20} />
              </View>
            </View>

            {preview ? (
              <View className="mt-3 rounded-xl border border-border bg-surface px-3 py-2">
                <Text className="font-sans text-xs text-muted-foreground">Estimated value</Text>
                <Text className="font-sans text-lg font-bold" style={{ color: colors.primary }}>{formatCurrency(preview.valueCents)}</Text>
                {rangeText(preview.rangeLowCents, preview.rangeHighCents) ? (
                  <Text className="font-sans text-[11px] text-muted-foreground">
                    Range {rangeText(preview.rangeLowCents, preview.rangeHighCents)} · refreshes monthly
                  </Text>
                ) : null}
              </View>
            ) : null}

            {errorText ? (
              <Text className="mt-3 font-sans text-sm text-danger" style={{ color: colors.danger }}>{errorText}</Text>
            ) : null}

            <View className="mt-4 gap-3 pb-8">
              {preview ? (
                <Button loading={addTrackedMut.isPending} disabled={busy || name.trim().length === 0} onPress={() => addTrackedMut.mutate()}>
                  Add Home
                </Button>
              ) : (
                <Button loading={previewMut.isPending} disabled={busy || addr.line1.trim().length < 3} onPress={() => previewMut.mutate()}>
                  Get Estimate
                </Button>
              )}
              <Button variant="ghost" disabled={busy} onPress={() => { setManual(true); setPreview(null); }}>
                Enter value manually instead
              </Button>
            </View>
          </>
        ) : (
          <>
            <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">Current value</Text>
            <CurrencyInput valueCents={manualCents} onChangeCents={setManualCents} />
            <View className="mt-3">
              <Input
                label="Property address (optional)"
                value={manualAddress}
                onChangeText={setManualAddress}
                placeholder="123 Main St, Austin, TX 78701"
                maxLength={250}
              />
            </View>
            {showPaywall ? (
              <View className="mt-4">
                <PlusUpsellCard
                  title="Automatic home valuation"
                  body="Estimate your home's value from its address and refresh it monthly — included in Compound Plus. You can still add it with a manual value for free. Manage your plan on the web."
                />
              </View>
            ) : null}
            {errorText ? (
              <Text className="mt-3 font-sans text-sm text-danger" style={{ color: colors.danger }}>{errorText}</Text>
            ) : null}
            <View className="mt-4 gap-3 pb-8">
              <Button loading={addManualMut.isPending} disabled={busy || name.trim().length === 0 || manualCents === null} onPress={() => addManualMut.mutate()}>
                Add Home
              </Button>
              {isPlus ? (
                <Button variant="ghost" disabled={busy} onPress={() => setManual(false)}>
                  Estimate from address instead
                </Button>
              ) : !showPaywall ? (
                <View className="flex-row items-center justify-center gap-2 py-2">
                  <Text
                    accessibilityRole="button"
                    onPress={() => setShowPaywall(true)}
                    className="font-sans text-sm font-semibold"
                    style={{ color: colors.primary }}
                  >
                    Auto-estimate from address
                  </Text>
                  <PlusBadge />
                </View>
              ) : null}
            </View>
          </>
        )}
      </ScrollView>
    </BottomSheet>
  );
}
