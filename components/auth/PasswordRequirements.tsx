"use client";

/**
 * Live password-requirements checklist — renders the shared policy rules
 * (lib/auth/password-policy.ts) with a check per rule as the user types.
 * Used wherever a NEW password is entered: signup (password mode) and
 * Settings → Security → PasswordPanel. Sign-in never shows it.
 */

import { PASSWORD_RULES, checkPasswordRules } from "@/lib/auth/password-policy";

export default function PasswordRequirements({ password }: { password: string }) {
  const results = checkPasswordRules(password);

  return (
    <ul className="space-y-1" aria-label="Password requirements">
      {PASSWORD_RULES.map(({ key, label }) => {
        const met = results[key];
        return (
          <li
            key={key}
            className={`flex items-center gap-2 text-xs transition-colors ${
              met
                ? "text-brand-green dark:text-mint"
                : "text-gray-500 dark:text-ink-50/55"
            }`}
          >
            {met ? (
              <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth={3} viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            ) : (
              <span className="w-3.5 h-3.5 shrink-0 flex items-center justify-center" aria-hidden="true">
                <span className="w-1.5 h-1.5 rounded-full bg-current opacity-60" />
              </span>
            )}
            <span>{label}</span>
            <span className="sr-only">{met ? " — met" : " — not met"}</span>
          </li>
        );
      })}
    </ul>
  );
}
