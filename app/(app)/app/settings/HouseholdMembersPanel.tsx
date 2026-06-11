"use client";

/**
 * Household Membership panel — lets the account owner invite a partner to
 * join their household so both can see a combined financial view.
 *
 * The owner sends an invite email; the partner clicks the link, signs in,
 * and their profile is linked to the household. The owner can also remove
 * members at any time.
 */

import { useState } from "react";
import { toast } from "sonner";
import type { HouseholdMember } from "@/lib/household";
import UserAvatar from "@/components/app/UserAvatar";

interface Props {
  currentUserId: string;
  isOwner:       boolean;
  members:       HouseholdMember[];
}

export function HouseholdMembersPanel({ currentUserId, isOwner, members }: Props) {
  const [memberList, setMemberList] = useState(members);
  const [email, setEmail]           = useState("");
  const [sending, setSending]       = useState(false);
  const [removing, setRemoving]     = useState<string | null>(null);

  async function sendInvite() {
    if (!email.trim()) return;
    setSending(true);
    try {
      const res = await fetch("/api/household/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
      });
      const json = await res.json() as { error?: string };
      if (!res.ok) { toast.error(json.error ?? "Could not send invitation"); return; }
      toast.success(`Invitation sent to ${email.trim()}`);
      setEmail("");
    } finally {
      setSending(false);
    }
  }

  async function removeMember(memberId: string) {
    setRemoving(memberId);
    try {
      const res = await fetch("/api/household/members", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberId }),
      });
      if (!res.ok) { toast.error("Could not remove member"); return; }
      setMemberList((prev) => prev.filter((m) => m.id !== memberId));
      toast.success("Member removed from household");
    } finally {
      setRemoving(null);
    }
  }

  const others = memberList.filter((m) => m.id !== currentUserId);

  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none p-6">
      <h2 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-1">Household Members</h2>
      <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-5">
        Invite your partner or spouse so you both see the same budgets, goals, and account balances.
        Members can view and edit their own data; the combined household view is accessible to all members.
      </p>

      {/* Current members */}
      {memberList.length > 0 && (
        <div className="space-y-2 mb-5">
          {memberList.map((m) => (
            <div key={m.id} className="flex items-center gap-3 p-3 bg-stone-50 dark:bg-ink-750 rounded-xl">
              <UserAvatar
                avatarKey={m.avatarKey}
                email={m.email}
                name={m.fullName}
                size={36}
              />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-brand-black dark:text-ink-50 truncate">
                  {m.fullName ?? "Unnamed member"}
                  {m.id === currentUserId && <span className="text-xs text-gray-400 ml-2">(you)</span>}
                </p>
                <p className="text-xs text-gray-400 capitalize">{m.role}</p>
              </div>
              {isOwner && m.id !== currentUserId && (
                <button
                  onClick={() => removeMember(m.id)}
                  disabled={removing === m.id}
                  className="text-xs text-rose-600 hover:text-rose-700 font-medium transition-colors disabled:opacity-50"
                >
                  {removing === m.id ? "Removing…" : "Remove"}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Invite form — owner only, up to 5 members total */}
      {isOwner && memberList.length < 5 ? (
        <div className={others.length > 0 ? "border-t border-stone-100 dark:border-white/8 pt-5" : ""}>
          <label htmlFor="household-invite-email" className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
            Invite Partner by Email
          </label>
          <div className="flex gap-2">
            <input
              id="household-invite-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") sendInvite(); }}
              placeholder="partner@example.com"
              maxLength={254}
              className="flex-1 px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green placeholder:text-gray-400"
            />
            <button
              onClick={sendInvite}
              disabled={sending || !email.trim()}
              className="px-4 py-2 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors disabled:opacity-50"
            >
              {sending ? "Sending…" : "Invite"}
            </button>
          </div>
          <p className="text-xs text-gray-400 mt-2">
            They&apos;ll get an email with a link to create their account and join your household.
          </p>
        </div>
      ) : !isOwner ? (
        <p className="text-sm text-gray-400 italic">Only the household owner can invite new members.</p>
      ) : (
        <p className="text-xs text-gray-400">Household is full (max 5 members).</p>
      )}
    </section>
  );
}
