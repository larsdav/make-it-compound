import { forwardRef, useId } from "react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

interface SelectProps extends Omit<ComponentPropsWithoutRef<"select">, "id"> {
  /** Visible field label. */
  label?: string;
  /** Helper text shown below the control (hidden when `error` is set). */
  hint?: ReactNode;
  /** Error message; sets `aria-invalid` and swaps the hint for the error copy. */
  error?: ReactNode;
  id?: string;
  /** `<option>` elements. */
  children: ReactNode;
}

/**
 * Native `<select>`, brand-styled to match `<Input>` (same surfaces, focus
 * ring, label/hint/error scaffolding) with a custom chevron. Native on purpose
 * — accessible and mobile-friendly by default. Pass `<option>`s as children.
 *
 * @category Forms
 */
const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { label, hint, error, id, className = "", children, ...props },
  ref,
) {
  const reactId = useId();
  const selectId = id ?? reactId;
  const describedById = `${selectId}-desc`;
  const invalid = Boolean(error);

  return (
    <div className="flex flex-col gap-1.5">
      {label && (
        <label htmlFor={selectId} className="text-sm font-semibold text-brand-black dark:text-ink-50">
          {label}
        </label>
      )}
      <div className="relative">
        <select
          ref={ref}
          id={selectId}
          aria-invalid={invalid || undefined}
          aria-describedby={hint || error ? describedById : undefined}
          className={`w-full appearance-none rounded-xl border bg-offwhite dark:bg-ink-700 px-3.5 py-2.5 pr-10 text-sm text-brand-black dark:text-ink-50 transition-colors focus:bg-white dark:focus:bg-ink-650 focus:outline-none focus:ring-2 focus:ring-brand-gold/40 ${
            invalid
              ? "border-danger focus:border-danger"
              : "border-stone-200 dark:border-white/10 focus:border-pine"
          } ${className}`}
          {...props}
        >
          {children}
        </select>
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-sage"
        >
          <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </span>
      </div>
      {(hint || error) && (
        <p id={describedById} className={`text-xs ${invalid ? "text-danger" : "text-sage"}`}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
});

export default Select;
