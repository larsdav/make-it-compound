import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import SettingsSubpageHeader from "@/components/app/SettingsSubpageHeader";
import { HouseholdMembersPanel } from "../HouseholdMembersPanel";
import { HouseholdSharePanel } from "../HouseholdSharePanel";
import { MAX_ACTIVE_LINKS_PER_USER } from "@/lib/household-share";
import { getUserHousehold, getHouseholdMembers } from "@/lib/household";

export const metadata: Metadata = {
  title: "Household",
  robots: { index: false, follow: false },
};

interface ShareLinkRow {
  id:             string;
  label:          string | null;
  expires_at:     string;
  created_at:     string;
  last_viewed_at: string | null;
}

export default async function HouseholdSettingsPage() {
  const user = await getRequestUser();
  if (!user) redirect("/login");
  const env = await getEnvAsync();
  const nowIso = new Date().toISOString();

  const [shareLinksRes, householdRow] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT id, label, expires_at, created_at, last_viewed_at
         FROM household_share_links
         WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
         ORDER BY created_at DESC`,
      )
      .bind(user.id, nowIso)
      .all<ShareLinkRow>(),
    getUserHousehold(user.id, env),
  ]);

  const householdMembers = householdRow
    ? await getHouseholdMembers(householdRow.id, env)
    : [];

  const origin = process.env.NEXT_PUBLIC_SITE_URL ?? "https://makeitcompound.com";
  const shareLinks = (shareLinksRes.results ?? []).map((r) => ({
    id:           r.id,
    label:        r.label,
    expiresAt:    r.expires_at,
    createdAt:    r.created_at,
    lastViewedAt: r.last_viewed_at,
    url:          `${origin}/share/${r.id}`,
  }));

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-0 space-y-6">
      <SettingsSubpageHeader title="Household" />
      <HouseholdMembersPanel
        currentUserId={user.id}
        isOwner={!householdRow || householdRow.owner_id === user.id}
        members={householdMembers}
      />
      <HouseholdSharePanel initialLinks={shareLinks} maxLinks={MAX_ACTIVE_LINKS_PER_USER} />
    </div>
  );
}
