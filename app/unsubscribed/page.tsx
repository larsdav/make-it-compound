import type { Metadata } from "next";
import Link from "next/link";
import Heading from "@/components/ui/Heading";

export const metadata: Metadata = {
  title:  "Unsubscribed",
  robots: { index: false, follow: false },
};

const LABEL: Record<string, string> = {
  nudge:           "mid-month budget check-ins",
  wins:            "Win of the Week emails",
  monthly_report:  "monthly family reports",
  all:             "all promotional emails",
};

export default async function UnsubscribedPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string }>;
}) {
  const { type } = await searchParams;
  const label = LABEL[type ?? "all"] ?? "those emails";

  return (
    <main className="min-h-screen bg-brand-cream flex items-center justify-center p-6">
      <div className="bg-white rounded-2xl shadow-sm p-8 max-w-md w-full text-center">
        <div className="text-4xl mb-3" aria-hidden="true">✉️</div>
        <Heading level={3} as="h1" className="mb-2">You&apos;re unsubscribed</Heading>
        <p className="text-sm text-gray-600 mb-6">
          You won&apos;t receive {label} from Compound anymore. You can re-enable
          them anytime in your account settings.
        </p>
        <Link
          href="/app/settings"
          className="inline-block px-5 py-2.5 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors"
        >
          Go to settings
        </Link>
      </div>
    </main>
  );
}
