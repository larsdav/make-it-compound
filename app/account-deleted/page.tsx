import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Account Deleted",
  robots: { index: false, follow: false },
};

export default function AccountDeletedPage() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-stone-50 dark:bg-gray-950 px-6">
      <div className="max-w-md w-full text-center">
        <div className="w-16 h-16 rounded-full bg-stone-100 dark:bg-gray-800 flex items-center justify-center mx-auto mb-6 text-3xl">
          ✓
        </div>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white mb-3">
          Your account has been deleted
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mb-8 leading-relaxed">
          All your financial data, transactions, and account information have been permanently removed.
          Any linked bank connections have been disconnected.
        </p>
        <Link
          href="/"
          className="inline-flex items-center gap-2 px-6 py-3 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors"
        >
          Return to home
        </Link>
      </div>
    </div>
  );
}
