import { forwardRef, useId } from "react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

interface InputProps extends Omit<ComponentPropsWithoutRef<"input">, "id"> {
  /** Visible field label. Omit only when an external `aria-label` is supplied. */
  label?: string;
  /** Helper text shown below the field (hidden when `error` is set). */
  hint?: ReactNode;
  /** Error message; sets `aria-invalid` and swaps the hint for the error copy. */
  error?: ReactNode;
  id?: string;
}

/**
 * Single-line text input — the canonical form field. Brand-styled with the
 * offwhite/ink surfaces, pine focus border, and gold focus ring; dark-mode
 * aware. Pairs a label, optional hint, and error message with the control and
 * wires up `aria-describedby` / `aria-invalid`. Use `<CurrencyInput>`-style
 * `inputMode="decimal"` for money fields.
 *
 * @category Forms
 */
const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, hint, error, id, className = "", ...props },
  ref,
) {
  const reactId = useId();
  const inputId = id ?? reactId;
  const describedById = `${inputId}-desc`;
  const invalid = Boolean(error);

  return (
    <div className="flex flex-col gap-1.5">
      {label && (
        <label htmlFor={inputId} className="text-sm font-semibold text-brand-black dark:text-ink-50">
          {label}
        </label>
      )}
      <input
        ref={ref}
        id={inputId}
        aria-invalid={invalid || undefined}
        aria-describedby={hint || error ? describedById : undefined}
        className={`w-full rounded-xl border bg-offwhite dark:bg-ink-700 px-3.5 py-2.5 text-sm text-brand-black dark:text-ink-50 placeholder:text-sage transition-colors focus:bg-white dark:focus:bg-ink-650 focus:outline-none focus:ring-2 focus:ring-brand-gold/40 ${
          invalid
            ? "border-danger focus:border-danger"
            : "border-stone-200 dark:border-white/10 focus:border-pine"
        } ${className}`}
        {...props}
      />
      {(hint || error) && (
        <p id={describedById} className={`text-xs ${invalid ? "text-danger" : "text-sage"}`}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
});

export default Input;
