"use client";

import { useState, useMemo } from "react";
import Link from "next/link";

interface ClientRow {
  id: string;
  full_name: string | null;
  email: string | null;
  status: "invited" | "active" | "paused";
  role: "user" | "client" | "customer" | "coach" | "admin";
  last_active_at: string | null;
  created_at: string;
}

const statusStyles: Record<ClientRow["status"], string> = {
  invited: "bg-amber-50 text-amber-700",
  active: "bg-brand-green-light text-brand-green",
  paused: "bg-stone-100 text-slate-500",
};

function formatDate(iso: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export default function ClientsTable({ clients }: { clients: ClientRow[] }) {
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | ClientRow["status"]>("all");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return clients.filter(c => {
      const matchesSearch = !q ||
        (c.full_name ?? "").toLowerCase().includes(q) ||
        (c.email ?? "").toLowerCase().includes(q);
      const matchesStatus = statusFilter === "all" || c.status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [clients, query, statusFilter]);

  if (clients.length === 0) {
    return (
      <div className="p-10 text-center text-sm text-slate-500">
        No clients yet.{" "}
        <Link href="/admin/invites" className="text-brand-green hover:underline">
          Send your first invite →
        </Link>
      </div>
    );
  }

  return (
    <>
      {/* Search + filter bar */}
      <div className="px-6 py-4 border-b border-stone-100 dark:border-gray-800 flex flex-col sm:flex-row gap-3">
        <input
          type="search"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Search by name or email…"
          className="flex-1 text-sm px-4 py-2 rounded-xl border border-stone-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-brand-black dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-green/30"
        />
        <div className="flex gap-2">
          {(["all", "active", "invited", "paused"] as const).map(s => (
            <button
              key={s}
              type="button"
              onClick={() => setStatusFilter(s)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors capitalize ${
                statusFilter === s
                  ? "bg-brand-green text-white"
                  : "bg-stone-100 dark:bg-gray-800 text-slate-600 dark:text-slate-400 hover:bg-stone-200 dark:hover:bg-gray-700"
              }`}
            >
              {s}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="p-10 text-center text-sm text-slate-500">No clients match your filters.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[560px]">
            <thead className="bg-stone-50 dark:bg-gray-800 text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
              <tr>
                <th className="text-left px-6 py-3">Client</th>
                <th className="text-left px-6 py-3">Status</th>
                <th className="text-left px-6 py-3">Joined</th>
                <th className="text-left px-6 py-3">Last active</th>
                <th className="px-6 py-3"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 dark:divide-gray-800">
              {filtered.map(c => (
                <tr key={c.id} className="hover:bg-stone-50 dark:hover:bg-gray-800">
                  <td className="px-6 py-4 max-w-[180px]">
                    <p className="font-medium text-brand-black dark:text-white truncate">{c.full_name ?? "—"}</p>
                    {c.email && <p className="text-xs text-slate-400 mt-0.5 truncate">{c.email}</p>}
                  </td>
                  <td className="px-6 py-4">
                    <span className={`inline-block text-xs font-semibold px-2.5 py-1 rounded-full ${statusStyles[c.status]}`}>
                      {c.status}
                    </span>
                  </td>
                  <td className="px-6 py-4 text-slate-500 whitespace-nowrap">{formatDate(c.created_at)}</td>
                  <td className="px-6 py-4 text-slate-500 whitespace-nowrap">{formatDate(c.last_active_at)}</td>
                  <td className="px-6 py-4 text-right">
                    <Link
                      href={`/admin/clients/${c.id}`}
                      className="text-brand-green font-semibold hover:text-brand-gold transition-colors"
                    >
                      View →
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="px-6 py-3 text-xs text-slate-400 border-t border-stone-100 dark:border-gray-800">
        {filtered.length} of {clients.length} client{clients.length !== 1 ? "s" : ""}
      </div>
    </>
  );
}
