import Link from "next/link";

/**
 * Restore offer expired (Gap 7): the archived setup is more than 12 months
 * old (stable code `setup_expired`, 403 from /api/budget-method/restore).
 * The data is too stale to bring back wholesale — "start fresh" is the only
 * path. Expected behavior; never logged to Sentry.
 */
export default function SetupExpired({
  methodName,
  startFreshHref,
}: {
  methodName: string;
  startFreshHref: string;
}) {
  return (
    <div role="alert" className="rounded-xl bg-off-white dark:bg-ink-750 border border-stone-200/70 dark:border-white/8 px-5 py-4">
      <p className="text-sm font-bold text-brand-black dark:text-ink-50">Your previous setup has expired</p>
      <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed mt-0.5 mb-3">
        It&apos;s been more than 12 months since you used {methodName}. Start fresh with a new setup.
      </p>
      <Link
        href={startFreshHref}
        className="inline-block px-4 py-2 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity min-h-[40px]"
      >
        Start fresh
      </Link>
    </div>
  );
}
