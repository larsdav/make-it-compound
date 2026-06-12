"use client";

/**
 * Optional account password (Settings → Security).
 *
 * Magic link stays the default sign-in; setting a password unlocks the
 * "Use a password instead" door on /login (POST /auth/password). Changing
 * it is the same action — Supabase replaces the credential — but requires
 * the CURRENT password (verified server-side in setPasswordAction).
 * Step-up gated server-side; on a stale step-up the action returns a
 * stepUpUrl we navigate to. The live requirements checklist mirrors the
 * shared policy in lib/auth/password-policy.ts.
 */

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import PasswordRequirements from "@/components/auth/PasswordRequirements";
import { passwordMeetsPolicy } from "@/lib/auth/password-policy";
import { setPasswordAction } from "./password-actions";

const inputClass =
  "w-full px-4 py-3 rounded-xl border border-stone-200 dark:border-white/10 dark:bg-ink-700 text-brand-black dark:text-ink-50 placeholder:text-gray-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent disabled:opacity-60";

export default function PasswordPanel({ hasPassword }: { hasPassword: boolean }) {
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function reset() {
    setCurrentPassword("");
    setPassword("");
    setConfirm("");
  }

  function submit() {
    if (password !== confirm) {
      toast.error("Passwords don't match.");
      return;
    }
    startTransition(async () => {
      const res = await setPasswordAction({
        password,
        ...(hasPassword ? { currentPassword } : {}),
      });
      if (!res.ok) {
        if (res.stepUpUrl) {
          router.push(res.stepUpUrl);
          return;
        }
        toast.error(res.error);
        return;
      }
      toast.success("Password saved. You can now sign in with it from the login page.");
      reset();
      setOpen(false);
      // The has_password stamp changed server-side; refresh so a first-time
      // set immediately requires the current password on the next change.
      router.refresh();
    });
  }

  const canSubmit =
    passwordMeetsPolicy(password) &&
    confirm.length > 0 &&
    (!hasPassword || currentPassword.length > 0);

  return (
    <div>
      <h3 className="text-sm font-semibold text-brand-black dark:text-ink-50 mb-1">Password</h3>
      <p className="text-xs text-gray-500 dark:text-ink-50/65 leading-relaxed mb-3">
        Optional — email links always work. Set a password to skip the inbox
        round-trip on the login page. Forgot it? Sign in with a link and set a
        new one here.
      </p>

      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="px-4 py-2.5 min-h-[44px] rounded-xl border border-stone-300 dark:border-white/10 text-sm font-semibold text-gray-700 dark:text-ink-50/80 hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors"
        >
          {hasPassword ? "Change password" : "Set a password"}
        </button>
      ) : (
        <div className="space-y-3 max-w-sm">
          {hasPassword && (
            <input
              type="password"
              autoComplete="current-password"
              placeholder="Current password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              disabled={pending}
              className={inputClass}
            />
          )}
          <input
            type="password"
            autoComplete="new-password"
            placeholder="New password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={pending}
            className={inputClass}
          />
          <PasswordRequirements password={password} />
          <input
            type="password"
            autoComplete="new-password"
            placeholder="Repeat it"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            disabled={pending}
            className={inputClass}
          />
          {confirm.length > 0 && confirm !== password && (
            <p className="text-xs text-rose-600 dark:text-rose-400">Passwords don&apos;t match yet.</p>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={submit}
              disabled={pending || !canSubmit}
              className="px-4 py-2.5 min-h-[44px] rounded-xl bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:bg-emerald-800 dark:hover:bg-evergreen transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {pending ? "Saving…" : "Save password"}
            </button>
            <button
              type="button"
              onClick={() => { setOpen(false); reset(); }}
              disabled={pending}
              className="px-4 py-2.5 min-h-[44px] rounded-xl text-sm font-medium text-gray-500 dark:text-ink-50/65 hover:text-gray-700 transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
