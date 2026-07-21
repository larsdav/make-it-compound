"use client";

/**
 * Plan-settings form — birth year, target retirement age, an optional FIRE
 * target override, expected real return, and safe withdrawal rate. Saves via
 * PUT /api/planning/settings, then `router.refresh()` re-renders the whole
 * page (hero + what-if + waterfall) against the freshly saved values — the
 * same mutate-then-refresh idiom as the waterfall card and /app/hsa.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import CollapsibleSection from "@/components/ui/CollapsibleSection";
import Input from "@/components/ui/Input";
import MoneyInput from "@/components/ui/MoneyInput";
import Button from "@/components/ui/Button";
import type { PlanSettingsData } from "./PlanClient";

async function readError(res: Response): Promise<string> {
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  return json.error ?? "Something went wrong. Please try again.";
}

export default function PlanSettingsSection({ initialSettings }: { initialSettings: PlanSettingsData }) {
  const router = useRouter();
  const [birthYear, setBirthYear] = useState(initialSettings.birthYear != null ? String(initialSettings.birthYear) : "");
  const [targetAge, setTargetAge] = useState(initialSettings.targetAge != null ? String(initialSettings.targetAge) : "");
  const [fireTargetCents, setFireTargetCents] = useState<number | null>(initialSettings.fireTargetCents);
  const [returnPct, setReturnPct] = useState(String(initialSettings.expectedRealReturnBps / 100));
  const [swrPct, setSwrPct] = useState(String(initialSettings.swrBps / 100));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setError(null);

    const byNum = birthYear.trim() === "" ? null : Number(birthYear);
    const taNum = targetAge.trim() === "" ? null : Number(targetAge);
    const retPct = Number(returnPct);
    const swrPctNum = Number(swrPct);

    if (byNum != null && (!Number.isInteger(byNum) || byNum < 1900 || byNum > 2100)) {
      setError("Enter a birth year between 1900 and 2100.");
      return;
    }
    if (taNum != null && (!Number.isInteger(taNum) || taNum < 25 || taNum > 100)) {
      setError("Enter a target age between 25 and 100.");
      return;
    }
    if (!Number.isFinite(retPct) || retPct < 0 || retPct > 15) {
      setError("Expected real return must be between 0% and 15%.");
      return;
    }
    if (!Number.isFinite(swrPctNum) || swrPctNum < 2 || swrPctNum > 6) {
      setError("Withdrawal rate must be between 2% and 6%.");
      return;
    }

    setPending(true);
    try {
      const res = await fetch("/api/planning/settings", {
        method:  "PUT",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({
          birthYear:             byNum,
          targetAge:             taNum,
          fireTargetCents,
          expectedRealReturnBps: Math.round(retPct * 100),
          swrBps:                Math.round(swrPctNum * 100),
        }),
      });
      if (!res.ok) { setError(await readError(res)); return; }
      toast.success("Plan settings saved");
      router.refresh();
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <CollapsibleSection title="Plan settings" summaryPadding="dense">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Input
          label="Birth year"
          type="number"
          inputMode="numeric"
          value={birthYear}
          onChange={(e) => setBirthYear(e.target.value)}
          placeholder="e.g. 1990"
          min={1900}
          max={2100}
        />
        <Input
          label="Target retirement age"
          type="number"
          inputMode="numeric"
          value={targetAge}
          onChange={(e) => setTargetAge(e.target.value)}
          placeholder="e.g. 47"
          min={25}
          max={100}
        />
        <MoneyInput
          label="FIRE target (optional)"
          valueCents={fireTargetCents}
          onChangeCents={setFireTargetCents}
          placeholder="Automatic (25× spending)"
          hint="Leave blank to use 25× your spending at your withdrawal rate."
        />
        <Input
          label="Expected real return (%)"
          type="number"
          inputMode="decimal"
          step="0.1"
          value={returnPct}
          onChange={(e) => setReturnPct(e.target.value)}
          hint="Annual, after inflation. 0–15%."
        />
        <Input
          label="Safe withdrawal rate (%)"
          type="number"
          inputMode="decimal"
          step="0.1"
          value={swrPct}
          onChange={(e) => setSwrPct(e.target.value)}
          hint="The classic default is 4%. 2–6%."
        />
      </div>
      {error && <p className="text-xs text-danger mt-3">{error}</p>}
      <div className="mt-4 flex justify-end">
        <Button type="button" variant="primary" size="sm" onClick={() => void save()} loading={pending}>
          {pending ? "Saving…" : "Save plan settings"}
        </Button>
      </div>
    </CollapsibleSection>
  );
}
