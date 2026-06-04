"use client";

import { useSyncExternalStore } from "react";

/**
 * Tab toggle for /resources — "For Coaches" vs "For Anyone".
 *
 * Server-side: both children render in the HTML so SEO sees everything,
 * accessible without JS (we just hide one on mount). Client-side: a small
 * toggle + URL hash sync (#for-coaches / #for-anyone) for deep linking.
 *
 * Keyboard: Tab + arrow keys navigate the role="tablist", per WAI-ARIA APG.
 *
 * State model uses `useSyncExternalStore` instead of `useEffect → setState`
 * because (a) the React 19 ESLint rule `react-hooks/set-state-in-effect`
 * rejects the latter, and (b) USES is the idiomatic way to bind React to
 * an external source like `location.hash`. `history.replaceState` does NOT
 * fire `hashchange`, so tab clicks dispatch a custom event to nudge the
 * store — same localStorage-dismiss pattern used elsewhere in the app.
 */

type TabId = "coaches" | "anyone";

const HASH_TO_TAB: Record<string, TabId> = {
  "#for-coaches": "coaches",
  "#for-anyone":  "anyone",
};

const TAB_EVENT = "mic:resource-tab-change";

function subscribeToHash(callback: () => void): () => void {
  window.addEventListener("hashchange", callback);
  window.addEventListener(TAB_EVENT,    callback);
  return () => {
    window.removeEventListener("hashchange", callback);
    window.removeEventListener(TAB_EVENT,    callback);
  };
}

function getClientTab(): TabId {
  return HASH_TO_TAB[window.location.hash] ?? "coaches";
}

// SSR snapshot — "coaches" is the primary audience under the coach-first pivot,
// so it doubles as the SEO default for crawlers landing at /resources with no hash.
function getServerTab(): TabId {
  return "coaches";
}

// Sentinel hook that flips to true once we're on the client. Lets us keep both
// panels visible on SSR (SEO + no-JS) and hide the inactive one after mount.
function useHydrated(): boolean {
  return useSyncExternalStore(
    () => () => {},  // no source to subscribe to — we only need the snapshot delta
    () => true,
    () => false,
  );
}

interface Props {
  coachesContent: React.ReactNode;
  anyoneContent:  React.ReactNode;
}

export default function ResourceTabs({ coachesContent, anyoneContent }: Props) {
  const active   = useSyncExternalStore(subscribeToHash, getClientTab, getServerTab);
  const hydrated = useHydrated();

  function selectTab(id: TabId) {
    const hash = id === "coaches" ? "#for-coaches" : "#for-anyone";
    if (window.location.hash !== hash) {
      history.replaceState(null, "", hash);
    }
    // replaceState doesn't emit hashchange — nudge the store ourselves.
    window.dispatchEvent(new Event(TAB_EVENT));
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      selectTab(active === "coaches" ? "anyone" : "coaches");
    }
  }

  return (
    <>
      <div className="bg-white dark:bg-gray-900 border-b border-stone-200 dark:border-gray-800 sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div
            role="tablist"
            aria-label="Resource audience"
            onKeyDown={onKeyDown}
            className="flex gap-1 -mb-px"
          >
            <TabButton
              id="coaches"
              label="For Coaches"
              sublabel="Practice tools + client handouts"
              active={active === "coaches"}
              onClick={() => selectTab("coaches")}
            />
            <TabButton
              id="anyone"
              label="For Anyone"
              sublabel="Calculators + guides for individuals"
              active={active === "anyone"}
              onClick={() => selectTab("anyone")}
            />
          </div>
        </div>
      </div>

      {/* Both panels exist in the DOM for SEO + no-JS users. Once hydrated,
          the inactive one is hidden. Before hydration both are visible
          (degraded but functional). */}
      <div
        role="tabpanel"
        id="panel-coaches"
        aria-labelledby="tab-coaches"
        hidden={hydrated && active !== "coaches"}
      >
        {coachesContent}
      </div>
      <div
        role="tabpanel"
        id="panel-anyone"
        aria-labelledby="tab-anyone"
        hidden={hydrated && active !== "anyone"}
      >
        {anyoneContent}
      </div>
    </>
  );
}

function TabButton({
  id, label, sublabel, active, onClick,
}: {
  id: TabId; label: string; sublabel: string; active: boolean; onClick: () => void;
}) {
  return (
    <button
      role="tab"
      id={`tab-${id}`}
      aria-selected={active}
      aria-controls={`panel-${id}`}
      tabIndex={active ? 0 : -1}
      onClick={onClick}
      className={`flex-1 sm:flex-none text-left px-5 sm:px-7 py-4 border-b-2 transition-colors min-h-[60px] ${
        active
          ? "border-brand-green text-brand-black dark:text-white"
          : "border-transparent text-slate-500 hover:text-brand-black dark:hover:text-white"
      }`}
    >
      <span className="block text-sm font-bold leading-tight">{label}</span>
      <span className="block text-xs text-slate-500 mt-0.5 hidden sm:inline-block">{sublabel}</span>
    </button>
  );
}
