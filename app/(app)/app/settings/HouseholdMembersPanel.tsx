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
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { HouseholdMember } from "@/lib/household";
import UserAvatar from "@/components/app/UserAvatar";
import Input from "@/components/ui/Input";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";

interface Props {
  currentUserId: string;
  isOwner:       boolean;
  members:       HouseholdMember[];
}

export function HouseholdMembersPanel({ currentUserId, isOwner, members }: Props) {
  const router = useRouter();
  const [memberList, setMemberList] = useState(members);
  const [email, setEmail]           = useState("");
  const [sending, setSending]       = useState(false);
  const [removing, setRemoving]     = useState<string | null>(null);
  const [leaving, setLeaving]       = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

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
    } catch {
      toast.error("Something went wrong. Please try again.");
    } finally {
      setRemoving(null);
      setConfirmingId(null);
    }
  }

  async function leaveHousehold() {
    setLeaving(true);
    try {
      const res = await fetch("/api/household/leave", { method: "POST" });
      const json = await res.json() as { error?: string };
      if (!res.ok) { toast.error(json.error ?? "Could not leave the household"); return; }
      toast.success("You've left the household");
      router.refresh();
    } catch {
      toast.error("Something went wrong. Please try again.");
    } finally {
      setLeaving(false);
      setConfirmLeave(false);
    }
  }

  const others = memberList.filter((m) => m.id !== currentUserId);

  return (
    <Card bordered className="p-6">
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
                confirmingId === m.id ? (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => removeMember(m.id)}
                      disabled={removing === m.id}
                      className="text-xs text-rose-600 hover:text-rose-700 font-medium transition-colors disabled:opacity-50"
                    >
                      {removing === m.id ? "Removing…" : "Yes, remove"}
                    </button>
                    <button
                      onClick={() => setConfirmingId(null)}
                      disabled={removing === m.id}
                      className="text-xs text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 font-medium transition-colors disabled:opacity-50"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => setConfirmingId(m.id)}
                    className="text-xs text-rose-600 hover:text-rose-700 font-medium transition-colors"
                  >
                    Remove
                  </button>
                )
              )}
            </div>
          ))}
        </div>
      )}

      {/* Invite form — owner only. Mirrors MAX_HOUSEHOLD_MEMBERS (2) from
          lib/household.ts; can't import the constant here (client bundle would
          pull in its server deps). A household is owner + one partner. */}
      {isOwner && memberList.length < 2 ? (
        <div className={others.length > 0 ? "border-t border-stone-100 dark:border-white/8 pt-5" : ""}>
          <label htmlFor="household-invite-email" className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
            Invite Partner by Email
          </label>
          <div className="flex gap-2 items-start">
            <div className="flex-1">
              <Input
                id="household-invite-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") sendInvite(); }}
                placeholder="partner@example.com"
                maxLength={254}
              />
            </div>
            <Button
              variant="primary"
              size="sm"
              onClick={sendInvite}
              loading={sending}
              disabled={!email.trim()}
            >
              {sending ? "Sending…" : "Invite"}
            </Button>
          </div>
          <p className="text-xs text-gray-400 mt-2">
            They&apos;ll get an email with a link to create their account and join your household.
          </p>
        </div>
      ) : !isOwner ? (
        <div className="space-y-4">
          <p className="text-sm text-gray-400 italic">Only the household owner can invite new members.</p>
          <div className="border-t border-stone-100 dark:border-white/8 pt-4">
            {confirmLeave ? (
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-sm text-gray-500 dark:text-ink-50/65">
                  Leave this household? You&apos;ll keep your own data, but lose the shared budget view
                  and coverage under the owner&apos;s plan.
                </p>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={leaveHousehold}
                  loading={leaving}
                  disabled={leaving}
                >
                  {leaving ? "Leaving…" : "Yes, leave household"}
                </Button>
                <button
                  onClick={() => setConfirmLeave(false)}
                  disabled={leaving}
                  className="px-3 py-2 rounded-xl text-xs font-semibold text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 transition-colors min-h-[36px]"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                onClick={() => setConfirmLeave(true)}
                className="text-xs text-rose-600 hover:text-rose-700 font-medium transition-colors"
              >
                Leave household
              </button>
            )}
          </div>
        </div>
      ) : (
        <p className="text-xs text-gray-400">Household is full (max 2 members).</p>
      )}
    </Card>
  );
}
