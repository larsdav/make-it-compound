"use client";

/**
 * Dedicated "Add a home" flow — the first-class entry point for real estate,
 * replacing the buried `Other → Property` subtype path. Address-first: enter an
 * address, we estimate the value and create the property account with
 * auto-tracking in one step (no manual amount). A manual-value fallback covers
 * an address we can't value (or when the AVM feature is off). Mirrors the web
 * AccountForm card styling. See specs/home-value-integration.md.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { addHomeWithValue, previewHomeValue, createAccount } from "@/app/(app)/actions";
import { fmtCents } from "@/lib/format";
import Input from "@/components/ui/Input";
import StateSelect from "@/components/ui/StateSelect";
import Button from "@/components/ui/Button";
import UpgradeToPlus from "@/components/billing/UpgradeToPlus";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

interface PreviewEstimate {
  valueCents: number;
  rangeLowCents: number | null;
  rangeHighCents: number | null;
}

function rangeText(low: number | null, high: number | null): string | null {
  if (low == null || high == null) return null;
  return `${fmtCents(low)} – ${fmtCents(high)}`;
}

export default function AddHomeForm({
  homeValueEnabled,
  isPlus = true,
  onDone,
}: {
  homeValueEnabled: boolean;
  /** Automatic valuation (AVM) is a Compound Plus feature — base users get the
   *  manual-value path plus a paywall on the auto-estimate affordance. */
  isPlus?: boolean;
  onDone: () => void;
}) {
  const router = useRouter();
  // The address-first AVM path is only offered when the feature is on AND the
  // user is Plus. Base users add the home with a manual value (free).
  const canEstimate = homeValueEnabled && isPlus;
  const [name, setName] = useState("Home");
  const [addr, setAddr] = useState({ line1: "", city: "", state: "", postalCode: "" });
  const [preview, setPreview] = useState<PreviewEstimate | null>(null);
  // Manual fallback: shown when the user opts out of (or can't get) an estimate.
  const [manual, setManual] = useState(!canEstimate);
  const [manualValue, setManualValue] = useState("");
  // Optional plain address stored on the manual home (editable later from the
  // home edit form); independent of AVM auto-valuation.
  const [manualAddress, setManualAddress] = useState("");
  const [showPaywall, setShowPaywall] = useState(false);
  const [busy, setBusy] = useState(false);

  async function handlePreview() {
    if (addr.line1.trim().length < 3) {
      toast.error("Enter the property's street address.");
      return;
    }
    setBusy(true);
    let res: Awaited<ReturnType<typeof previewHomeValue>>;
    try {
      res = await previewHomeValue(addr);
    } catch (err) {
      setBusy(false);   // never reached the old setBusy(false) → button spun forever
      logClientError("home_value.preview_failed", err, { module: "app.add-home" });
      toastActionError(err, "Couldn't get an estimate. Check your connection and try again.");
      return;
    }
    setBusy(false);
    if ("error" in res && res.error) { toast.error(res.error); return; }
    if ("estimate" in res && res.estimate) {
      setPreview({
        valueCents: res.estimate.valueCents,
        rangeLowCents: res.estimate.rangeLowCents,
        rangeHighCents: res.estimate.rangeHighCents,
      });
    }
  }

  async function handleAddTracked() {
    if (name.trim().length < 1) { toast.error("Give the home a name."); return; }
    setBusy(true);
    let res: Awaited<ReturnType<typeof addHomeWithValue>>;
    try {
      res = await addHomeWithValue({ name, ...addr });
    } catch (err) {
      setBusy(false);
      logClientError("home_value.add_tracked_failed", err, { module: "app.add-home" });
      toastActionError(err, "Couldn't add the home. Check your connection and try again — what you entered is still here.");
      return;
    }
    setBusy(false);
    if ("error" in res && res.error) { toast.error(res.error); return; }
    toast.success("Home added — its value will refresh automatically each month.");
    onDone();
    router.refresh();
  }

  async function handleAddManual() {
    if (name.trim().length < 1) { toast.error("Give the home a name."); return; }
    if (!/^-?\d*\.?\d{0,2}$/.test(manualValue) || manualValue === "") {
      toast.error("Enter the home's current value.");
      return;
    }
    setBusy(true);
    let res: Awaited<ReturnType<typeof createAccount>>;
    try {
      res = await createAccount({
        name,
        institution_name: "",
        mask: "",
        type: "other",
        subtype: "property",
        current_balance: manualValue,
        available_balance: "",
        address: manualAddress,
      });
    } catch (err) {
      setBusy(false);
      logClientError("home_value.add_manual_failed", err, { module: "app.add-home" });
      toastActionError(err, "Couldn't add the home. Check your connection and try again — what you entered is still here.");
      return;
    }
    setBusy(false);
    if (res?.error) { toast.error(res.error); return; }
    toast.success("Home added.");
    onDone();
    router.refresh();
  }

  return (
    <div className="space-y-3">
      <p className="text-sm font-semibold text-brand-black dark:text-ink-50">Add a Home or Property</p>

      <Input
        label="Name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Primary Residence"
        maxLength={100}
      />

      {/* Plus paywall — base user tapped the auto-estimate affordance. */}
      {showPaywall && (
        <UpgradeToPlus
          feature="Automatic home valuation"
          description="Estimate your home's value from its address and refresh it automatically each month — included in Compound Plus. You can still add it with a manual value for free."
        />
      )}

      {/* Estimate path — address-first, no manual amount. Plus only. */}
      {canEstimate && !manual && !showPaywall && (
        <>
          <Input
            label="Street address"
            value={addr.line1}
            onChange={(e) => { setAddr((a) => ({ ...a, line1: e.target.value })); setPreview(null); }}
            placeholder="123 Main St"
            maxLength={200}
            autoComplete="address-line1"
          />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <Input label="City" value={addr.city} onChange={(e) => { setAddr((a) => ({ ...a, city: e.target.value })); setPreview(null); }} placeholder="City" maxLength={100} autoComplete="address-level2" />
            <StateSelect label="State" value={addr.state} onChange={(e) => { setAddr((a) => ({ ...a, state: e.target.value })); setPreview(null); }} />
            <Input label="ZIP" value={addr.postalCode} onChange={(e) => { setAddr((a) => ({ ...a, postalCode: e.target.value })); setPreview(null); }} placeholder="78701" maxLength={20} autoComplete="postal-code" inputMode="numeric" />
          </div>

          {preview && (
            <div className="rounded-lg bg-stone-50 dark:bg-ink-750 border border-stone-200 dark:border-white/8 px-3 py-2">
              <p className="text-xs text-gray-500 dark:text-ink-50/65">Estimated value</p>
              <p className="text-lg font-bold tabular-nums text-brand-green">{fmtCents(preview.valueCents)}</p>
              {rangeText(preview.rangeLowCents, preview.rangeHighCents) && (
                <p className="text-[11px] text-gray-500 dark:text-ink-50/65 tabular-nums">
                  Range {rangeText(preview.rangeLowCents, preview.rangeHighCents)} · refreshes monthly
                </p>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            {!preview ? (
              <Button size="sm" onClick={handlePreview} loading={busy} disabled={busy}>Get Estimate</Button>
            ) : (
              <Button size="sm" onClick={handleAddTracked} loading={busy} disabled={busy}>Add Home</Button>
            )}
            <Button size="sm" variant="ghost" onClick={onDone} disabled={busy}>Cancel</Button>
            <button
              type="button"
              onClick={() => { setManual(true); setPreview(null); }}
              className="ml-auto self-center text-xs text-gray-500 dark:text-ink-50/65 hover:underline"
            >
              Enter value manually instead
            </button>
          </div>
        </>
      )}

      {/* Manual fallback — no address / AVM off. */}
      {manual && (
        <>
          <Input
            label="Current value"
            value={manualValue}
            onChange={(e) => setManualValue(e.target.value.replace(/[^\d.]/g, ""))}
            placeholder="450000"
            inputMode="decimal"
          />
          <Input
            label="Property address (optional)"
            value={manualAddress}
            onChange={(e) => setManualAddress(e.target.value)}
            placeholder="123 Main St, Austin, TX 78701"
            maxLength={250}
            autoComplete="street-address"
          />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={handleAddManual} loading={busy} disabled={busy}>Add Home</Button>
            <Button size="sm" variant="ghost" onClick={onDone} disabled={busy}>Cancel</Button>
            {canEstimate ? (
              <button
                type="button"
                onClick={() => setManual(false)}
                className="ml-auto self-center text-xs text-gray-500 dark:text-ink-50/65 hover:underline"
              >
                Estimate from address instead
              </button>
            ) : homeValueEnabled && !isPlus && !showPaywall ? (
              <button
                type="button"
                onClick={() => setShowPaywall(true)}
                className="ml-auto self-center inline-flex items-center gap-1.5 text-xs text-brand-green dark:text-mint hover:underline"
              >
                Auto-estimate from address
                <span className="inline-flex items-center rounded-full bg-gradient-gold px-1.5 py-0.5 text-[10px] font-bold text-white">Plus</span>
              </button>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
