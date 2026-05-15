import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Accounts",
  robots: { index: false, follow: false },
};

export default function AccountsPage() {
  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <h1 className="text-3xl font-bold text-brand-black mb-2">Linked accounts</h1>
      <p className="text-sm text-slate-600 mb-8">
        Bank, credit card, and savings accounts connected via Plaid.
      </p>
      <div className="bg-white rounded-3xl shadow-sm p-10 text-center text-sm text-slate-500">
        Plaid Link integration arrives in Phase 2.
      </div>
    </div>
  );
}
