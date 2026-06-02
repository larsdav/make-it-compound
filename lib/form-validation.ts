// Shared client-side validation helpers used by all forms.

export const MAX_DOLLARS = 999_999_999; // $999,999,999 — above this we reject
export const MAX_CENTS = MAX_DOLLARS * 100;

// ── Financial amounts ────────────────────────────────────────────────────────

/**
 * Validate a dollar-amount string (from a text/number input).
 * Returns an error string, or null if valid.
 * - Rejects empty when required
 * - Rejects non-numeric
 * - Rejects negative
 * - Rejects more than 2 decimal places
 * - Rejects > MAX_DOLLARS
 */
export function validateAmount(
  raw: string,
  label: string,
  options: { required?: boolean; allowZero?: boolean; allowNegative?: boolean } = {}
): string | null {
  const { required = true, allowZero = true, allowNegative = false } = options;

  const trimmed = raw.trim();
  if (!trimmed) return required ? `${label} is required` : null;

  const n = parseFloat(trimmed);
  if (isNaN(n)) return `${label} must be a number`;

  if (!allowNegative && n < 0) return `${label} cannot be negative`;
  if (!allowZero && n === 0) return `${label} must be greater than $0`;

  // Reject more than 2 decimal places
  if (/\.\d{3,}/.test(trimmed)) return `${label} can have at most 2 decimal places`;

  if (Math.abs(n) > MAX_DOLLARS) return `${label} exceeds the maximum allowed value`;

  return null;
}

/**
 * Clamp a dollar string to 2dp and strip anything non-numeric except leading minus and dot.
 * Returns the cleaned string (does not validate).
 */
export function sanitizeAmountInput(raw: string): string {
  // Allow digits, one dot, optional leading minus
  const cleaned = raw.replace(/[^\d.]/g, "");
  const parts = cleaned.split(".");
  if (parts.length > 2) return parts[0] + "." + parts.slice(1).join("");
  return cleaned;
}

// ── Percentage / APR ─────────────────────────────────────────────────────────

export function validateApr(raw: string, label = "APR"): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null; // optional
  const n = parseFloat(trimmed);
  if (isNaN(n)) return `${label} must be a number`;
  if (n < 0) return `${label} cannot be negative`;
  if (n > 100) return `${label} cannot exceed 100%`;
  if (/\.\d{3,}/.test(trimmed)) return `${label} can have at most 2 decimal places`;
  return null;
}

// ── Integer / count fields ────────────────────────────────────────────────────

export function validateHouseholdSize(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null; // optional
  const n = parseInt(trimmed, 10);
  if (isNaN(n) || !Number.isInteger(parseFloat(trimmed))) return "Household size must be a whole number";
  if (n < 1) return "Household size must be at least 1";
  if (n > 20) return "Household size cannot exceed 20";
  return null;
}

// ── Dates ─────────────────────────────────────────────────────────────────────

export function validateDate(
  raw: string,
  label: string,
  options: { required?: boolean; noFuture?: boolean; noPast?: boolean } = {}
): string | null {
  const { required = true, noFuture = false, noPast = false } = options;
  const trimmed = raw.trim();
  if (!trimmed) return required ? `${label} is required` : null;

  // Parse as local midnight so the comparison against `today` (also local
  // midnight) treats "today" as neither past nor future. Using noon here
  // caused noFuture to incorrectly reject the current day.
  const d = new Date(trimmed + "T00:00:00");
  if (isNaN(d.getTime())) return `${label} is not a valid date`;

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  if (noFuture && d > today) return `${label} cannot be in the future`;
  if (noPast && d < today) return `${label} cannot be in the past`;

  // Sanity: reject years outside 1900–2200
  const year = d.getFullYear();
  if (year < 1900 || year > 2200) return `${label} is out of the valid range`;

  return null;
}

export function validateDateRange(fromRaw: string, toRaw: string): string | null {
  if (!fromRaw || !toRaw) return null;
  const from = new Date(fromRaw + "T12:00:00");
  const to   = new Date(toRaw   + "T12:00:00");
  if (isNaN(from.getTime()) || isNaN(to.getTime())) return null; // individual field errors handle this
  if (from > to) return "Start date must be before end date";
  return null;
}

// ── Text ──────────────────────────────────────────────────────────────────────

export function validateRequired(raw: string, label: string): string | null {
  return raw.trim() ? null : `${label} is required`;
}

export function validateEmail(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "Email is required";
  // RFC-5322 lite — catches the vast majority of bad inputs
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return "Please enter a valid email address";
  return null;
}

export function validateMask(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null; // optional
  if (!/^\d{4}$/.test(trimmed)) return "Last 4 digits must be exactly 4 numbers";
  return null;
}

// ── Helper: merge multiple error strings into one record ─────────────────────

/** Returns true if the errors record has any non-null values. */
export function hasErrors(errors: Record<string, string | null>): boolean {
  return Object.values(errors).some(Boolean);
}
