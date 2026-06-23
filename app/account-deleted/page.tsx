import type { Metadata } from "next";
import Link from "next/link";
import Heading from "@/components/ui/Heading";

export const metadata: Metadata = {
  title: "Account Deleted",
  robots: { index: false, follow: false },
};

export default function AccountDeletedPage() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-stone-50 dark:bg-ink-900 px-6">
      <div className="max-w-md w-full text-center">
        <div className="w-16 h-16 rounded-full bg-stone-100 dark:bg-ink-750 flex items-center justify-center mx-auto mb-6 text-3xl">
          ✓
        </div>
        <Heading level={2} as="h1" className="mb-3">
          Your account has been deleted
        </Heading>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-8 leading-relaxed">
          All your financial data, transactions, and account information have been permanently removed.
          Any linked bank connections have been disconnected.
        </p>
        <Link
          href="/"
          className="inline-flex items-center gap-2 px-6 py-3 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors"
        >
          Return to home
        </Link>
      </div>
    </div>
  );
}
