import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import SettingsForm from "./SettingsForm";

export const metadata: Metadata = {
  title: "Settings",
  robots: { index: false, follow: false },
};

export default async function SettingsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const { data: profile } = await supabase
    .from("profiles")
    .select("full_name, household_size, monthly_income_cents")
    .eq("id", user!.id)
    .single();

  return (
    <div className="max-w-2xl mx-auto px-6 lg:px-8 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Settings</p>
        <h1 className="text-2xl font-bold text-brand-black">Account settings</h1>
      </div>

      {/* Profile */}
      <div className="bg-white rounded-2xl shadow-sm p-6">
        <h2 className="text-sm font-bold text-brand-black mb-5">Profile</h2>
        <div className="mb-5 pb-5 border-b border-stone-100">
          <p className="text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">Email</p>
          <p className="text-sm text-brand-black">{user?.email}</p>
          <p className="text-xs text-slate-400 mt-1">Email cannot be changed here. Contact your coach to update it.</p>
        </div>
        <SettingsForm
          fullName={profile?.full_name ?? null}
          householdSize={profile?.household_size ?? null}
          monthlyIncomeCents={profile?.monthly_income_cents ?? null}
          email={user?.email ?? ""}
        />
      </div>

      {/* Categories */}
      <div className="bg-white rounded-2xl shadow-sm p-6">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-bold text-brand-black">Categories</h2>
          <a
            href="/app/settings/categories"
            className="text-xs font-semibold text-brand-green hover:text-brand-green/80 transition-colors"
          >
            Manage →
          </a>
        </div>
        <p className="text-sm text-slate-500">Create, edit, or archive the categories used for your budget and transactions.</p>
      </div>

      {/* Data & privacy */}
      <div className="bg-white rounded-2xl shadow-sm p-6">
        <h2 className="text-sm font-bold text-brand-black mb-3">Data & privacy</h2>
        <p className="text-sm text-slate-500 leading-relaxed">
          When bank connections are enabled, you'll be able to disconnect linked accounts and delete all your data from this page. Contact your coach if you need data removed now.
        </p>
      </div>
    </div>
  );
}
