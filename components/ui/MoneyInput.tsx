"use client";

import { forwardRef, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

function parseToCents(s: string): number | null {
  const cleaned = s.replace(/[^0-9.]/g, "");
  if (cleaned === "" || cleaned === ".") return null;
  const dollars = parseFloat(cleaned);
  if (Number.isNaN(dollars)) return null;
  return Math.round(dollars * 100);
}

function centsToStr(cents: number | null | undefined): string {
  if (cents == null) return "";
  return (cents / 100).toFixed(2);
}

interface MoneyInputProps {
  /** Controlled value in integer cents (null = empty). */
  valueCents: number | null;
  /** Emitted on edit, in integer cents (null when cleared). */
  onChangeCents: (cents: number | null) => void;
  label?: string;
  hint?: ReactNode;
  error?: ReactNode;
  id?: string;
  name?: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  /** Accessible name when there's no visible `label` (e.g. an inline edit
   *  under a section heading). */
  "aria-label"?: string;
}

/**
 * Money field — integer **cents** end-to-end (the app's currency contract).
 * Renders a `$`-prefixed, `inputMode="decimal"` field with the DS Input
 * surfaces; parses user dollars to cents on change and tidies to 2dp on blur.
 * Always use this for money — never a raw numeric text field.
 *
 * @category Forms
 */
const MoneyInput = forwardRef<HTMLInputElement, MoneyInputProps>(function MoneyInput(
  { valueCents, onChangeCents, label, hint, error, id, name, placeholder = "0.00", disabled, required, className = "", "aria-label": ariaLabel },
  ref,
) {
  const reactId = useId();
  const inputId = id ?? reactId;
  const describedById = `${inputId}-desc`;
  const invalid = Boolean(error);
  const focused = useRef(false);
  const [display, setDisplay] = useState(() => centsToStr(valueCents));

  // Re-sync from props when the value changes externally (not mid-edit).
  useEffect(() => {
    if (!focused.current && parseToCents(display) !== valueCents) {
      setDisplay(centsToStr(valueCents));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valueCents]);

  return (
    <div className="flex flex-col gap-1.5">
      {label && (
        <label htmlFor={inputId} className="text-sm font-semibold text-brand-black dark:text-ink-50">
          {label}
        </label>
      )}
      <div className="relative">
        <span aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sage">
          $
        </span>
        <input
          ref={ref}
          id={inputId}
          name={name}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={display}
          placeholder={placeholder}
          disabled={disabled}
          required={required}
          aria-label={!label ? ariaLabel : undefined}
          aria-invalid={invalid || undefined}
          aria-describedby={hint || error ? describedById : undefined}
          onFocus={() => { focused.current = true; }}
          onBlur={() => { focused.current = false; setDisplay(centsToStr(valueCents)); }}
          onChange={(e) => {
            const raw = e.target.value.replace(/[^0-9.]/g, "");
            setDisplay(raw);
            onChangeCents(parseToCents(raw));
          }}
          className={`w-full rounded-xl border bg-offwhite dark:bg-ink-700 pl-7 pr-3.5 py-2.5 text-sm tabular-nums text-brand-black dark:text-ink-50 placeholder:text-sage transition-colors focus:bg-white dark:focus:bg-ink-650 focus:outline-none focus:ring-2 focus:ring-brand-gold/40 ${
            invalid
              ? "border-danger focus:border-danger"
              : "border-stone-200 dark:border-white/10 focus:border-pine"
          } ${className}`}
        />
      </div>
      {(hint || error) && (
        <p id={describedById} className={`text-xs ${invalid ? "text-danger dark:text-danger-on-ink" : "text-sage"}`}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
});

export default MoneyInput;
