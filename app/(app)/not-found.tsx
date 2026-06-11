import Link from "next/link";

export default function AppNotFound() {
  return (
    <div className="min-h-[70vh] flex items-center justify-center px-4 py-16">
      <div className="text-center max-w-sm">
        <p className="text-6xl font-bold text-brand-green leading-none mb-4 select-none">404</p>
        <h1 className="text-xl font-bold text-brand-black dark:text-ink-50 mb-2">Page Not Found</h1>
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
