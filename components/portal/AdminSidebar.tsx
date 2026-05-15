"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

const NAV = [
  { label: "Clients", href: "/admin" },
  { label: "Invites", href: "/admin/invites" },
  { label: "Audit log", href: "/admin/audit" },
];

export default function AdminSidebar({ userEmail }: { userEmail: string }) {
  const pathname = usePathname();

  async function signOut() {
    const supabase = createClient();
    await supabase.auth.signOut();
    window.location.href = "/auth/sign-in";
  }

  return (
    <aside className="hidden lg:flex flex-col w-64 shrink-0 bg-brand-black text-white min-h-screen">
      <div className="px-6 py-5 border-b border-white/10">
        <Link href="/" className="text-lg font-bold tracking-tight">
          Make It <span className="text-brand-gold">Compound</span>
        </Link>
        <p className="text-xs text-brand-gold mt-1 uppercase tracking-widest">Admin</p>
      </div>

      <nav className="flex-1 px-3 py-4 space-y-1">
        {NAV.map(({ label, href }) => {
          const active = pathname === href || (href !== "/admin" && pathname.startsWith(`${href}/`));
          return (
            <Link
              key={href}
              href={href}
              className={`block px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                active
                  ? "bg-white/10 text-brand-gold"
                  : "text-white/70 hover:bg-white/5 hover:text-white"
              }`}
            >
              {label}
            </Link>
          );
        })}

        <div className="pt-4 mt-4 border-t border-white/10">
          <Link
            href="/app"
            className="block px-3 py-2.5 rounded-xl text-sm font-medium text-white/70 hover:bg-white/5 hover:text-white transition-colors"
          >
            ← Client view
          </Link>
        </div>
      </nav>

      <div className="border-t border-white/10 p-4">
        <p className="text-xs text-white/40 truncate mb-2">{userEmail}</p>
        <button
          type="button"
          onClick={signOut}
          className="text-sm text-white/60 hover:text-white transition-colors"
        >
          Sign out
        </button>
      </div>
    </aside>
  );
}
