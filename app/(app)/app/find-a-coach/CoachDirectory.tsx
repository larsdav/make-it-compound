"use client";

/**
 * In-app coach directory. Renders a filterable card list of approved
 * coaches accepting clients. Specialty chips filter client-side from the
 * initial server payload — no extra round trips needed at this volume.
 */

import { useMemo, useState } from "react";
import Image from "next/image";
import Link from "next/link";

interface Coach {
  id:          string;
  firstName:   string;
  lastInitial: string;
  bio:         string;
  specialties: string[];
  bookingUrl:  string;
  avatarUrl:   string | null;
}

export default function CoachDirectory({
  initialCoaches, specialties,
}: {
  initialCoaches: Coach[];
  specialties:    string[];
}) {
  const [selected, setSelected] = useState<string | null>(null);

  const visible = useMemo(() => {
    if (!selected) return initialCoaches;
    return initialCoaches.filter((c) => c.specialties.includes(selected));
  }, [initialCoaches, selected]);

  if (initialCoaches.length === 0) {
    return (
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-10 text-center">
        <div className="text-4xl mb-3" aria-hidden="true">👋</div>
        <h2 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-2">
          We&apos;re onboarding coaches now
        </h2>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 max-w-sm mx-auto">
          The directory will fill up soon. Check back, or reach out and we&apos;ll
          match you with a coach when one is available.
        </p>
        <Link
          href="/contact"
          className="inline-block mt-5 px-5 py-2.5 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors"
        >
          Get in touch
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {specialties.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setSelected(null)}
            className={`px-3 py-1 rounded-full text-xs font-semibold border transition-colors ${
              selected === null
                ? "bg-brand-green dark:bg-pine-deep text-white border-brand-green"
                : "border-stone-200 dark:border-white/5 text-gray-500 dark:text-ink-50/65 hover:border-brand-green hover:text-brand-green"
            }`}
          >
            All
          </button>
          {specialties.map((s) => (
            <button
              key={s}
              onClick={() => setSelected(s)}
              className={`px-3 py-1 rounded-full text-xs font-semibold border transition-colors ${
                selected === s
                  ? "bg-brand-green dark:bg-pine-deep text-white border-brand-green"
                  : "border-stone-200 dark:border-white/5 text-gray-500 dark:text-ink-50/65 hover:border-brand-green hover:text-brand-green"
              }`}
            >
              {s}
            </button>
          ))}
        </div>
      )}

      <ul className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {visible.map((c) => (
          <li key={c.id} className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
            <div className="flex items-start gap-4 mb-3">
              {c.avatarUrl ? (
                <Image
                  src={c.avatarUrl}
                  alt={`${c.firstName} ${c.lastInitial}.`}
                  width={48}
                  height={48}
                  unoptimized
                  className="w-12 h-12 rounded-full object-cover shrink-0 bg-stone-100"
                />
              ) : (
                <div className="w-12 h-12 rounded-full bg-brand-green/10 text-brand-green font-bold grid place-items-center shrink-0">
                  {c.firstName[0]?.toUpperCase() ?? "?"}
                </div>
              )}
              <div className="flex-1 min-w-0">
                <p className="text-base font-bold text-brand-black dark:text-ink-50">
                  {c.firstName} {c.lastInitial}.
                </p>
                {c.specialties.length > 0 && (
                  <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">
                    {c.specialties.slice(0, 3).join(" · ")}
                  </p>
                )}
              </div>
            </div>
            {c.bio && (
              <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed mb-4">
                {c.bio}
              </p>
            )}
            {c.bookingUrl ? (
              <a
                href={c.bookingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block w-full text-center px-4 py-2 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors"
              >
                Book a Free Intro Call →
              </a>
            ) : (
              <Link
                href="/contact"
                className="inline-block w-full text-center px-4 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors"
              >
                Get in touch
              </Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
