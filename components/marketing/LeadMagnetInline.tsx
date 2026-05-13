import Link from "next/link";

export default function LeadMagnetInline() {
  return (
    <div className="not-prose my-8 bg-brand-green-light border-l-4 border-brand-gold rounded-r-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
      <div>
        <p className="text-xs font-bold text-brand-green uppercase tracking-wider mb-1">
          Free Download
        </p>
        <p className="text-slate-700 font-medium leading-snug">
          Enjoying this? Grab the free Family Budget Starter Kit and put it into
          practice today.
        </p>
      </div>
      <Link
        href="/free-budget-kit"
        className="shrink-0 inline-block bg-brand-gold text-brand-black text-sm font-bold px-5 py-2.5 rounded-xl hover:bg-amber-400 transition-colors"
      >
        Download Free Kit
      </Link>
    </div>
  );
}
