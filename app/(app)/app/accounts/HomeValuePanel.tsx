"use client";

/**
 * Home-value (AVM) controls for a manual PROPERTY account, rendered inline under
 * the account row on /app/accounts. Owner-only (the parent gates on
 * a.user_id === currentUserId). Calls the home-value Server Actions, which share
 * lib/mutations/home-value + the provider abstraction with the mobile REST
 * mirrors. Detail: specs/home-value-integration.md.
 */

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  previewHomeValue,
  linkHomeValue,
  refreshHomeValue,
  updateHomeValueSettings,
  detachHomeValue,
} from "@/app/(app)/actions";
import { fmtCents } from "@/lib/format";
import Input from "@/components/ui/Input";
import StateSelect from "@/components/ui/StateSelect";
import Button from "@/components/ui/Button";
import UpgradeToPlus from "@/components/billing/UpgradeToPlus";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

export interface HomeValueState {
  provider: string;
  autoSync: boolean;
  isManualOverride: boolean;
  lastSyncedAt: string | null;
  latestEstimate: {
    valueCents: number;
    rangeLowCents: number | null;
    rangeHighCents: number | null;
    asOf: string;
  } | null;
}

interface PreviewEstimate {
  valueCents: number;
  rangeLowCents: number | null;
  rangeHighCents: number | null;
}

function providerLabel(id: string): string {
  return id === "rentcast" ? "RentCast" : id;
}

function rangeText(low: number | null, high: number | null): string | null {
  if (low == null || high == null) return null;
  return `${fmtCents(low)} – ${fmtCents(high)}`;
}

export default function HomeValuePanel({
  accountId,
  homeValue,
  currentAddress = null,
  isPlus = true,
}: {
  accountId: string;
  homeValue: HomeValueState | null;
  /** The address already stored on the account (plain attribute, set via the
   *  edit form or a prior link). Seeds the address form so "Change address"
   *  and first-time tracking show what's on file instead of opening blank. */
  currentAddress?: string | null;
  /** Automatic valuation is a Compound Plus feature — base users see a paywall
   *  instead of the address form. */
  isPlus?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [showForm, setShowForm] = useState(false);
  const [showPaywall, setShowPaywall] = useState(false);
  const [addr, setAddr] = useState({ line1: "", city: "", state: "", postalCode: "" });
  const [preview, setPreview] = useState<PreviewEstimate | null>(null);
  const [busy, setBusy] = useState(false);

  // Open the address form seeded with whatever's on file. The provider accepts
  // a full address in line1 (the same shape the monthly refresh re-sends), so a
  // stored single-line address prefills line1 with city/state/zip left blank.
  function openAddressForm() {
    setPreview(null);
    setAddr({ line1: currentAddress ?? "", city: "", state: "", postalCode: "" });
    setShowForm(true);
  }

  function refresh() {
    startTransition(() => router.refresh());
  }

  async function handlePreview() {
    if (addr.line1.trim().length < 3) {
      toast.error("Enter the property's street address.");
      return;
    }
    setBusy(true);
    // Every handler here assigns into a pre-declared `res` and clears `busy` in
    // the catch: on a throw the old code never reached its `setBusy(false)`, so
    // the button spun forever with no message.
    let res: Awaited<ReturnType<typeof previewHomeValue>>;
    try {
      res = await previewHomeValue(addr);
    } catch (err) {
      setBusy(false);
      logClientError("home_value.preview_failed", err, { module: "app.home-value" });
      toastActionError(err, "Couldn't get an estimate. Check your connection and try again.");
      return;
    }
    setBusy(false);
    if ("error" in res && res.error) {
      toast.error(res.error);
      return;
    }
    if ("estimate" in res && res.estimate) {
      setPreview({
        valueCents: res.estimate.valueCents,
        rangeLowCents: res.estimate.rangeLowCents,
        rangeHighCents: res.estimate.rangeHighCents,
      });
    }
  }

  async function handleLink() {
    setBusy(true);
    let res: Awaited<ReturnType<typeof linkHomeValue>>;
    try {
      res = await linkHomeValue(accountId, addr);
    } catch (err) {
      setBusy(false);
      logClientError("home_value.link_failed", err, { module: "app.home-value" });
      toastActionError(err, "Couldn't link the address. Check your connection and try again — the address you entered is still here.");
      return;
    }
    setBusy(false);
    if (res?.error) {
      toast.error(res.error);
      return;
    }
    // Same endpoint links a new address or re-points an existing one, so the
    // copy reads for both the first link and a "Change address" re-link.
    toast.success(
      homeValue
        ? "Address updated — value re-estimated."
        : "Home value linked — it'll refresh automatically each month.",
    );
    setShowForm(false);
    setPreview(null);
    setAddr({ line1: "", city: "", state: "", postalCode: "" });
    refresh();
  }

  // Shared address-entry form — used to link an unlinked property AND to change
  // the address of an already-linked one (re-link re-estimates the value).
  function addressForm(submitLabel: string) {
    return (
      <div className="mt-2 rounded-xl border border-stone-200 dark:border-white/8 bg-stone-50 dark:bg-ink-750 p-3 space-y-2">
        <p className="text-xs text-gray-600 dark:text-ink-50/70">
          Enter the property address to get an automated value estimate, refreshed monthly.
        </p>
        <Input
          value={addr.line1}
          onChange={(e) => { setAddr((a) => ({ ...a, line1: e.target.value })); setPreview(null); }}
          placeholder="Street address"
          aria-label="Street address"
          autoComplete="address-line1"
        />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <Input value={addr.city} onChange={(e) => { setAddr((a) => ({ ...a, city: e.target.value })); setPreview(null); }} placeholder="City" aria-label="City" autoComplete="address-level2" />
          <StateSelect value={addr.state} onChange={(e) => { setAddr((a) => ({ ...a, state: e.target.value })); setPreview(null); }} aria-label="State" />
          <Input value={addr.postalCode} onChange={(e) => { setAddr((a) => ({ ...a, postalCode: e.target.value })); setPreview(null); }} placeholder="ZIP" aria-label="ZIP" autoComplete="postal-code" inputMode="numeric" />
        </div>

        {preview && (
          <div className="rounded-lg bg-white dark:bg-ink-800 border border-stone-200 dark:border-white/8 px-3 py-2">
            <p className="text-sm font-semibold tabular-nums text-brand-green">{fmtCents(preview.valueCents)}</p>
            {rangeText(preview.rangeLowCents, preview.rangeHighCents) && (
              <p className="text-[11px] text-gray-500 dark:text-ink-50/65 tabular-nums">
                Estimated range {rangeText(preview.rangeLowCents, preview.rangeHighCents)}
              </p>
            )}
          </div>
        )}

        <div className="flex gap-2 pt-0.5">
          {!preview ? (
            <Button size="sm" onClick={handlePreview} loading={busy} disabled={disabled}>Get Estimate</Button>
          ) : (
            <Button size="sm" onClick={handleLink} loading={busy} disabled={disabled}>{submitLabel}</Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => { setShowForm(false); setPreview(null); setAddr({ line1: "", city: "", state: "", postalCode: "" }); }}
            disabled={disabled}
          >
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  async function handleRefresh() {
    setBusy(true);
    let res: Awaited<ReturnType<typeof refreshHomeValue>>;
    try {
      res = await refreshHomeValue(accountId);
    } catch (err) {
      setBusy(false);
      logClientError("home_value.refresh_failed", err, { module: "app.home-value" });
      toastActionError(err, "Couldn't refresh the value. Check your connection and try again — the stored value is unchanged.");
      return;
    }
    setBusy(false);
    if (res?.error) {
      toast.error(res.error);
      return;
    }
    toast.success(
      res.skippedDueToOverride
        ? "Estimate recorded. Your manual value is kept — turn off the manual override to use the new estimate."
        : "Home value refreshed.",
    );
    refresh();
  }

  async function handleToggle(settings: { autoSync?: boolean; manualOverride?: boolean }) {
    setBusy(true);
    let res: Awaited<ReturnType<typeof updateHomeValueSettings>>;
    try {
      res = await updateHomeValueSettings(accountId, settings);
    } catch (err) {
      setBusy(false);
      logClientError("home_value.settings_failed", err, { module: "app.home-value" });
      toastActionError(err, "Couldn't save that setting. Check your connection and try again.");
      // Re-read from the server so the toggle snaps back to its real state
      // rather than sitting on the value the user just clicked.
      refresh();
      return;
    }
    setBusy(false);
    if (res?.error) {
      toast.error(res.error);
      return;
    }
    refresh();
  }

  async function handleDetach() {
    if (!confirm("Stop auto-valuing this property? Its value becomes manual again. History is kept.")) return;
    setBusy(true);
    let res: Awaited<ReturnType<typeof detachHomeValue>>;
    try {
      res = await detachHomeValue(accountId);
    } catch (err) {
      setBusy(false);
      logClientError("home_value.detach_failed", err, { module: "app.home-value" });
      toastActionError(err, "Couldn't stop tracking this property. Check your connection and try again — it's still being auto-valued.");
      return;
    }
    setBusy(false);
    if (res?.error) {
      toast.error(res.error);
      return;
    }
    toast.success("Stopped tracking home value.");
    refresh();
  }

  const disabled = busy || pending;

  // ── Not linked: offer to start tracking ──────────────────────────────────
  if (!homeValue) {
    // Base tier — automatic valuation is a Plus feature. Show a badged affordance
    // that opens the paywall; the property's manual value stays editable on the
    // account row itself.
    if (!isPlus) {
      if (showPaywall) {
        return (
          <div className="mt-2">
            <UpgradeToPlus
              feature="Automatic home valuation"
              description="Track this home's value automatically with a monthly estimate (AVM) — included in Compound Plus."
            />
          </div>
        );
      }
      return (
        <div className="mt-2 pl-1">
          <button
            type="button"
            onClick={() => setShowPaywall(true)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-brand-green dark:text-mint hover:underline"
          >
            Track this home&apos;s value automatically
            <span className="inline-flex items-center rounded-full bg-gradient-gold px-1.5 py-0.5 text-[10px] font-bold text-white">Plus</span>
          </button>
        </div>
      );
    }
    if (!showForm) {
      return (
        <div className="mt-2 pl-1">
          <button
            type="button"
            onClick={openAddressForm}
            className="text-xs font-medium text-brand-green dark:text-mint hover:underline"
          >
            Track this home&apos;s value automatically
          </button>
        </div>
      );
    }
    return addressForm("Use This Value");
  }

  // ── Linked: show value + controls ────────────────────────────────────────
  // "Change address" reuses the address form (re-link re-estimates the value).
  if (showForm) return addressForm("Update Address");
  const est = homeValue.latestEstimate;
  return (
    <div className="mt-2 rounded-xl border border-stone-200 dark:border-white/8 bg-stone-50 dark:bg-ink-750 p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-brand-green dark:text-mint">
          <span className="w-1.5 h-1.5 rounded-full bg-brand-green dark:bg-mint" aria-hidden="true" />
          Auto-valued by {providerLabel(homeValue.provider)}
        </span>
        <button
          type="button"
          onClick={handleDetach}
          disabled={disabled}
          className="text-[11px] text-gray-500 dark:text-ink-50/65 hover:text-rose-500 disabled:opacity-40"
        >
          Stop tracking
        </button>
      </div>

      {est && rangeText(est.rangeLowCents, est.rangeHighCents) && (
        <p className="text-[11px] text-gray-500 dark:text-ink-50/65 tabular-nums">
          Estimated range {rangeText(est.rangeLowCents, est.rangeHighCents)}
        </p>
      )}

      {homeValue.isManualOverride && (
        <p className="text-[11px] text-gold-deep dark:text-gold-light">
          You&apos;ve set this value manually — automatic estimates are recorded but won&apos;t change the balance.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-0.5">
        <Button size="sm" variant="ghost" onClick={handleRefresh} loading={busy} disabled={disabled}>
          Refresh now
        </Button>
        <button
          type="button"
          onClick={openAddressForm}
          disabled={disabled}
          className="text-xs font-medium text-brand-green dark:text-mint hover:underline disabled:opacity-40"
        >
          Change address
        </button>
        <label className="inline-flex items-center gap-1.5 text-xs text-gray-600 dark:text-ink-50/70 cursor-pointer">
          <input
            type="checkbox"
            checked={homeValue.autoSync}
            onChange={(e) => handleToggle({ autoSync: e.target.checked })}
            disabled={disabled}
            className="rounded border-stone-300 text-brand-green focus:ring-brand-green"
          />
          Auto-refresh monthly
        </label>
        <label className="inline-flex items-center gap-1.5 text-xs text-gray-600 dark:text-ink-50/70 cursor-pointer">
          <input
            type="checkbox"
            checked={homeValue.isManualOverride}
            onChange={(e) => handleToggle({ manualOverride: e.target.checked })}
            disabled={disabled}
            className="rounded border-stone-300 text-brand-green focus:ring-brand-green"
          />
          Keep my manual value
        </label>
      </div>
    </div>
  );
}
