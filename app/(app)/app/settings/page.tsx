import { redirect } from "next/navigation";

/**
 * Settings index — redirects to the Account subpage. The settings UI was
 * reorganised into per-topic subpages in 2026-05; this page exists only
 * to avoid breaking inbound links to `/app/settings`.
 */
export default function SettingsIndex() {
  redirect("/app/settings/account");
}
