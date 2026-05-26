import { Suspense } from "react";
import SettingsNav from "./_components/SettingsNav";

/**
 * Settings layout — left-rail nav on lg+, horizontal scrollable tabs on
 * smaller viewports. Existing subpages (categories, rules, coach,
 * billing) and the new ones (account, notifications, security,
 * household, data) all render inside the right-hand column with their
 * own `max-w-2xl` content shell, so this layout doesn't dictate widths.
 */
export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="py-6 lg:py-8">
      <div className="px-4 sm:px-6 lg:px-4 mb-5">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Settings</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Account Settings</h1>
      </div>

      <div className="lg:flex lg:gap-8 px-4 sm:px-6 lg:px-4 lg:px-4">
        <Suspense fallback={null}>
          <SettingsNav />
        </Suspense>

        {/* Subpages provide their own inner max-w + padding inside this column. */}
        <main className="flex-1 min-w-0 -mx-4 sm:-mx-6 lg:mx-0">
          {children}
        </main>
      </div>
    </div>
  );
}
