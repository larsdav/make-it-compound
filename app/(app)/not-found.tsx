import Link from "next/link";
import Heading from "@/components/ui/Heading";

export default function AppNotFound() {
  return (
    <div className="min-h-[70vh] flex items-center justify-center px-4 py-16">
      <div className="text-center max-w-sm">
        <p className="text-6xl font-bold text-brand-green leading-none mb-4 select-none">404</p>
        <Heading level={3} as="h1" className="mb-2">Page Not Found</Heading>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-8">
          That page doesn&apos;t exist in your portal.
        </p>
        <Link
          href="/app"
          className="inline-flex items-center justify-center px-5 py-2.5 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors"
        >
          Back to dashboard
        </Link>
      </div>
    </div>
  );
}
