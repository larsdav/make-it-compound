import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Settings", robots: { index: false, follow: false } };

export default async function SettingsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  return (
    <div className="max-w-2xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <h1 className="text-3xl font-bold text-brand-black mb-8">Settings</h1>

      <section className="bg-white rounded-3xl shadow-sm p-8 mb-6">
        <h2 className="text-sm font-bold text-brand-black uppercase tracking-widest mb-4">
          Account
        </h2>
        <dl className="space-y-3 text-sm">
          <div className="flex justify-between">
            <dt className="text-slate-500">Email</dt>
            <dd className="font-medium text-brand-black">{user?.email}</dd>
          </div>
        </dl>
      </section>

      <section className="bg-white rounded-3xl shadow-sm p-8">
        <h2 className="text-sm font-bold text-brand-black uppercase tracking-widest mb-4">
          Data & privacy
        </h2>
        <p className="text-sm text-slate-600 leading-relaxed mb-4">
          Disconnect linked banks and delete your data at any time. Full
          self-service controls arrive alongside Plaid integration in Phase 2.
        </p>
      </section>
    </div>
  );
}
