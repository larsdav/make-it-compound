import Link from "next/link";
import { dismissGettingStarted } from "@/app/(app)/actions";

export interface ChecklistItem {
  key:   string;
  label: string;
  done:  boolean;
  href:  string;
  hint?: string;
}

interface Props {
  items:     ChecklistItem[];
  dismissed: boolean;
}

/**
 * Server-rendered post-onboarding checklist. Sits on the dashboard until the
 * user is fully set up or hits "Hide". Auto-hides when every item is done so
 * power users never see it again without an explicit dismiss.
 *
 * Items are computed server-side from real data (accounts row exists, budget
 * row exists, ...) — no client cache to drift out of sync.
 */
export default function GettingStartedChecklist({ items, dismissed }: Props) {
  const completeCount = items.filter((i) => i.done).length;
  const allDone = completeCount === items.length;
  if (dismissed || allDone) return null;

  const pct = Math.round((completeCount / items.length) * 100);

  return (
    <section
      aria-labelledby="gs-heading"
      className="bg-white dark:bg-gray-900 border border-stone-200 dark:border-gray-800 rounded-2xl px-6 py-5 shadow-sm dark:shadow-none"
    >
      <div className="flex items-start justify-between gap-4 mb-3">
        <div>
          <h2 id="gs-heading" className="font-semibold text-brand-black dark:text-white">
            Get the most out of Compound
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {completeCount} of {items.length} done · {pct}%
          </p>
        </div>
        <form action={dismissGettingStarted}>
          <button
            type="submit"
            className="text-xs text-slate-500 dark:text-slate-400 hover:text-brand-black dark:hover:text-white underline"
            aria-label="Hide getting started checklist"
          >
            Hide
          </button>
        </form>
      </div>

      <div className="h-1.5 bg-stone-100 dark:bg-gray-700 rounded-full overflow-hidden mb-4">
        <div
          className="h-full bg-brand-green transition-all"
          style={{ width: `${pct}%` }}
        />
      </div>

      <ul className="space-y-1">
        {items.map((item) => (
          <li key={item.key}>
            <Link
              href={item.href}
              className={`flex items-start gap-3 p-2.5 -mx-2.5 rounded-xl transition-colors ${
                item.done ? "opacity-60" : "hover:bg-stone-50 dark:hover:bg-gray-800/50"
              }`}
            >
              <span
                aria-hidden="true"
                className={`mt-0.5 w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${
                  item.done
                    ? "bg-brand-green border-brand-green"
                    : "border-stone-300 dark:border-gray-600"
                }`}
              >
                {item.done && (
                  <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                  </svg>
                )}
              </span>
              <span className="flex-1 min-w-0">
                <span
                  className={`block text-sm font-medium ${
                    item.done
                      ? "line-through text-slate-400 dark:text-slate-500"
                      : "text-brand-black dark:text-white"
                  }`}
                >
                  {item.label}
                </span>
                {item.hint && !item.done && (
                  <span className="block text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                    {item.hint}
                  </span>
                )}
              </span>
              {!item.done && (
                <span aria-hidden="true" className="text-slate-400 dark:text-slate-500 text-sm shrink-0 mt-0.5">
                  →
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
