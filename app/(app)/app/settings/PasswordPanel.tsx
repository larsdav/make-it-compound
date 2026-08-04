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
import Input from "@/components/ui/Input";
import Button from "@/components/ui/Button";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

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
      let res: Awaited<ReturnType<typeof setPasswordAction>>;
      try {
        res = await setPasswordAction({
          password,
          ...(hasPassword ? { currentPassword } : {}),
        });
      } catch (err) {
        // Never log the error object here — the payload holds the password.
        logClientError("settings.set_password_failed", err, { module: "app.password-panel" });
        toastActionError(err, "Couldn't save your password. Check your connection and try again.");
        return;
      }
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
        <Button
          type="button"
          variant="neutral"
          size="sm"
          onClick={() => setOpen(true)}
        >
          {hasPassword ? "Change password" : "Set a password"}
        </Button>
      ) : (
        <div className="space-y-3 max-w-sm">
          {hasPassword && (
            <Input
              type="password"
              aria-label="Current password"
              autoComplete="current-password"
              placeholder="Current password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              disabled={pending}
            />
          )}
          <Input
            type="password"
            aria-label="New password"
            autoComplete="new-password"
            placeholder="New password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={pending}
          />
          <PasswordRequirements password={password} />
          <Input
            type="password"
            aria-label="Repeat password"
            autoComplete="new-password"
            placeholder="Repeat it"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            disabled={pending}
          />
          {confirm.length > 0 && confirm !== password && (
            <p className="text-xs text-rose-600 dark:text-rose-400">Passwords don&apos;t match yet.</p>
          )}
          <div className="flex gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={submit}
              loading={pending}
              disabled={!canSubmit}
            >
              {pending ? "Saving…" : "Save password"}
            </Button>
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
