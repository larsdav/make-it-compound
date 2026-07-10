/**
 * Shared active/inactive classes for the coach portal's underline tab bars
 * (InviteTabs, SettingsTabNav). Per CLAUDE.md, dark-surface primary
 * interactive is Pine/Mint, not evergreen — both tab bars must render
 * identically in both themes, so the color treatment lives here once
 * instead of being hand-copied into each component.
 */
export const TAB_ACTIVE_CLASSES =
  "border-brand-green text-brand-green dark:border-emerald-400 dark:text-emerald-400 bg-white dark:bg-ink-800";
export const TAB_INACTIVE_CLASSES =
  "border-transparent text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50";
