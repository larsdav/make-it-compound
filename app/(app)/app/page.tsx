import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Dashboard",
  robots: { index: false, follow: false },
};

export default function AppDashboard() {
  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-10">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">
          Welcome back
        </p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black leading-tight">
          Your money at a glance
        </h1>
      </header>

      <div className="bg-white rounded-3xl shadow-sm p-10 text-center">
        <div className="w-14 h-14 rounded-2xl bg-brand-green-light text-brand-green flex items-center justify-center mx-auto mb-5">
          <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 21h18M5 21V10m4 11V10m6 11V10m4 11V10M3 10l9-7 9 7" />
          </svg>
        </div>
        <h2 className="text-xl font-bold text-brand-black mb-2">
          Connect a bank to get started
        </h2>
        <p className="text-sm text-slate-600 leading-relaxed max-w-md mx-auto mb-7">
          We use Plaid to securely connect to your accounts. Your credentials are
          never shared with us — and you can disconnect at any time from Settings.
        </p>
        <Link
          href="/app/accounts"
          className="inline-block bg-brand-gold text-brand-black font-bold px-7 py-3.5 rounded-xl hover:bg-amber-400 transition-colors text-sm"
        >
          Connect a bank →
        </Link>
      </div>
    </div>
  );
}
