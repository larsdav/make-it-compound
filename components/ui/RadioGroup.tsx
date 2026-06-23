"use client";

import { useId } from "react";
import type { ReactNode } from "react";

interface RadioOption {
  value: string;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
}

interface RadioGroupProps {
  /** Shared `name` for the underlying radio inputs (required for native grouping). */
  name: string;
  /** Selected value (controlled). */
  value?: string;
  /** Called with the chosen value. */
  onChange?: (value: string) => void;
  options: RadioOption[];
  /** Group label rendered as the fieldset legend. */
  label?: string;
}

/**
 * Single-choice radio group rendered as a fieldset. Native radios tinted with
 * `accent-brand-green`; each row (label + optional description) is the click
 * target. For binary on/off prefer `<Switch>`; for multi-select use `<Checkbox>`.
 *
 * @category Forms
 */
export default function RadioGroup({ name, value, onChange, options, label }: RadioGroupProps) {
  const reactId = useId();

  return (
    <fieldset className="flex flex-col gap-2">
      {label && (
        <legend className="text-sm font-semibold text-brand-black dark:text-ink-50 mb-1">
          {label}
        </legend>
      )}
      {options.map((opt) => {
        const optId = `${reactId}-${opt.value}`;
        return (
          <label
            key={opt.value}
            htmlFor={optId}
            className={`flex items-start gap-3 ${opt.disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
          >
            <input
              id={optId}
              type="radio"
              name={name}
              value={opt.value}
              checked={value === opt.value}
              disabled={opt.disabled}
              onChange={() => onChange?.(opt.value)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-brand-green"
            />
            <span className="flex flex-col">
              <span className="text-sm text-brand-black dark:text-ink-50 leading-snug">{opt.label}</span>
              {opt.description && (
                <span className="text-xs text-sage leading-relaxed mt-0.5">{opt.description}</span>
              )}
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}
