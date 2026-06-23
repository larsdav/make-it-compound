"use client";

import { useId } from "react";
import type { ReactNode } from "react";

interface RadioCardOption {
  value: string;
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
}

interface RadioCardsProps {
  name: string;
  value?: string;
  onChange?: (value: string) => void;
  options: RadioCardOption[];
  /** Group label (fieldset legend). */
  label?: string;
  /** Column count at sm+ (default 1 = stacked). */
  columns?: 1 | 2 | 3;
}

const COLS: Record<1 | 2 | 3, string> = {
  1: "grid-cols-1",
  2: "grid-cols-1 sm:grid-cols-2",
  3: "grid-cols-1 sm:grid-cols-3",
};

/**
 * Single-choice selectable cards — the standard pattern for method / plan /
 * option pickers (replaces hand-built radio "card" grids). Selected card gets
 * the brand-green ring + tint; the whole card is the target. For a compact
 * list use `<RadioGroup>`.
 *
 * @category Forms
 */
export default function RadioCards({ name, value, onChange, options, label, columns = 1 }: RadioCardsProps) {
  const reactId = useId();

  return (
    <fieldset>
      {label && (
        <legend className="text-sm font-semibold text-brand-black dark:text-ink-50 mb-2">{label}</legend>
      )}
      <div className={`grid gap-3 ${COLS[columns]}`}>
        {options.map((opt) => {
          const optId = `${reactId}-${opt.value}`;
          const selected = value === opt.value;
          return (
            <label
              key={opt.value}
              htmlFor={optId}
              className={`relative flex items-start gap-3 rounded-2xl border p-4 transition-colors ${
                opt.disabled
                  ? "opacity-50 cursor-not-allowed border-stone-200 dark:border-white/10"
                  : "cursor-pointer " +
                    (selected
                      ? "border-brand-green dark:border-mint ring-1 ring-brand-green dark:ring-mint bg-brand-green-light dark:bg-mint/10"
                      : "border-stone-200 dark:border-white/10 hover:border-brand-green/50 dark:hover:border-mint/40")
              }`}
            >
              <input
                id={optId}
                type="radio"
                name={name}
                value={opt.value}
                checked={selected}
                disabled={opt.disabled}
                onChange={() => onChange?.(opt.value)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-brand-green"
              />
              {opt.icon && <span className="shrink-0 text-brand-green dark:text-mint" aria-hidden="true">{opt.icon}</span>}
              <span className="flex min-w-0 flex-col">
                <span className="text-sm font-semibold text-brand-black dark:text-ink-50">{opt.title}</span>
                {opt.description && (
                  <span className="text-xs text-sage leading-relaxed mt-0.5">{opt.description}</span>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
