"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { updateProfile } from "@/app/(app)/actions";

interface Props {
  fullName: string | null;
  householdSize: number | null;
  monthlyIncomeCents: number | null;
  email: string;
}

const inputCls = "w-full px-4 py-2.5 border border-stone-200 dark:border-gray-600 rounded-xl text-sm text-brand-black dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-brand-green bg-white dark:bg-gray-800";
const labelCls = "block text-xs font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider mb-1.5";

export default function SettingsForm({ fullName, householdSize, monthlyIncomeCents, email }: Props) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setError("");
    setSaved(false);
    const fd = new FormData(e.currentTarget);
    const result = await updateProfile({
      full_name: fd.get("full_name") as string,
      household_size: fd.get("household_size") as string,
      monthly_income: fd.get("monthly_income") as string,
    });
    setSaving(false);
    if (result.error) { toast.error(result.error); setError(result.error); return; }
    toast.success("Profile saved");
    setSaved(true);
    router.refresh();
    setTimeout(() => setSaved(false), 3000);
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <div>
        <label className={labelCls}>Full name</label>
        <input name="full_name" type="text" defaultValue={fullName ?? ""} placeholder="Jane Smith" className={inputCls} />
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className={labelCls}>Household size</label>
          <input name="household_size" type="number" min="1" max="20" defaultValue={householdSize ?? ""} placeholder="2" className={inputCls} />
        </div>
        <div>
          <label className={labelCls}>Monthly take-home income</label>
          <div className="relative">
            <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm">$</span>
            <input name="monthly_income" type="number" min="0" step="0.01"
              defaultValue={monthlyIncomeCents ? (monthlyIncomeCents / 100).toFixed(2) : ""}
              placeholder="5000.00" className={`${inputCls} pl-7`} />
          </div>
        </div>
      </div>

      {error && <p className="text-sm text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-4 py-3">{error}</p>}

      <div className="flex items-center gap-3 pt-2">
        <button
          type="submit"
          disabled={saving}
          className="bg-brand-green text-white font-semibold text-sm px-6 py-2.5 rounded-xl hover:bg-emerald-800 transition-colors disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save changes"}
        </button>
        {saved && <span className="text-sm text-brand-green font-medium">Saved!</span>}
      </div>
    </form>
  );
}
