"use client";

/**
 * PWA install nudge. Captures the `beforeinstallprompt` event (Chromium) and
 * shows a small, dismissable bar offering to install Compound to the home
 * screen / desktop. Dismissal is remembered in localStorage so we don't pester.
 *
 * iOS Safari fires no `beforeinstallprompt`; there's no programmatic install
 * there, so we stay silent rather than render dead UI. The component renders
 * nothing until a real prompt is available.
 */

import { useEffect, useState } from "react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const DISMISS_KEY = "mic-pwa-install-dismissed";

export default function InstallPrompt() {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      if (localStorage.getItem(DISMISS_KEY)) return;
    } catch {
      /* private mode — proceed without persistence */
    }
    // Already installed (standalone) → never prompt.
    if (window.matchMedia("(display-mode: standalone)").matches) return;

    const onPrompt = (e: Event) => {
      e.preventDefault();
      setDeferred(e as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  if (!deferred) return null;

  function dismiss() {
    try { localStorage.setItem(DISMISS_KEY, "1"); } catch { /* ignore */ }
    setDeferred(null);
  }

  async function install() {
    if (!deferred) return;
    await deferred.prompt();
    await deferred.userChoice.catch(() => undefined);
    dismiss();
  }

  return (
    <div className="fixed inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] z-50 mx-auto max-w-md rounded-2xl border border-stone-200 bg-white p-4 shadow-lg lg:bottom-4 lg:left-auto lg:right-4 lg:mx-0 dark:border-white/8 dark:bg-ink-800">
      <div className="flex items-center gap-3">
        <div className="flex-1">
          <p className="text-sm font-semibold text-brand-black dark:text-ink-50">Install Compound</p>
          <p className="text-sm text-stone-500 dark:text-ink-50/65">
            Add it to your home screen for one-tap access and notifications.
          </p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          className="min-h-[44px] rounded-xl px-3 py-2 text-sm font-medium text-stone-500 hover:bg-stone-100 dark:text-ink-50/65 dark:hover:bg-ink-750"
        >
          Not now
        </button>
        <button
          type="button"
          onClick={install}
          className="min-h-[44px] rounded-xl bg-brand-green px-4 py-2 text-sm font-semibold text-white hover:bg-brand-green/90"
        >
          Install
        </button>
      </div>
    </div>
  );
}
