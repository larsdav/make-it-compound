import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Client detail",
  robots: { index: false, follow: false },
};

interface ClientProfile {
  id: string;
  full_name: string | null;
  status: "invited" | "active" | "paused";
  household_size: number | null;
  monthly_income_cents: number | null;
  last_active_at: string | null;
  created_at: string;
}

export default async function ClientDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createClient();

  const { data: client } = await supabase
    .from("profiles")
    .select("id, full_name, status, household_size, monthly_income_cents, last_active_at, created_at")
    .eq("id", id)
    .maybeSingle<ClientProfile>();

  if (!client) notFound();

  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <Link
        href="/admin"
        className="text-brand-green text-sm font-medium hover:text-brand-gold mb-6 inline-block transition-colors"
      >
        ← All clients
      </Link>

      <header className="mb-10">
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black leading-tight">
          {client.full_name ?? "Unnamed client"}
        </h1>
        <p className="text-sm text-slate-500 mt-2">
          Status: <span className="font-medium">{client.status}</span> · Joined{" "}
          {new Date(client.created_at).toLocaleDateString()}
        </p>
      </header>

      <div className="bg-white rounded-3xl shadow-sm p-8 text-sm text-slate-500">
        Read-only deep view (accounts, transactions, budget, goals) ships in Phase 6.
      </div>
    </div>
  );
}
