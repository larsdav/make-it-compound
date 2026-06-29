/**
 * Initials for a person-attribution avatar fallback (used by the household
 * transaction chip when a member has no uploaded photo).
 *
 * First + last word, up to two letters. Single word → first two letters.
 * Empty/whitespace → "?". "Household member" → "HM".
 */
export function ownerInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}
