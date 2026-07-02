import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { listConnectedCustomers } from "@/lib/coach/access";
import { dbListCoachServices, dbListCoachInvoices } from "@/lib/mutations/coach-payments";
import { coachCanUsePayments } from "@/lib/coach/payments-access";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import Alert from "@/components/ui/Alert";
import ServicesManager from "./ServicesManager";
import InvoicesList from "./InvoicesList";
import IssueInvoiceButton from "./IssueInvoiceButton";

export const metadata: Metadata = {
  title: "Payments",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function CoachPaymentsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string | null }>();
  if (profile?.role !== "coach" && profile?.role !== "admin") redirect("/app");

  // Plan-tier gate (v1): client invoicing is a Pro-plan feature. A coach not on
  // Pro (or with the feature killed) is bounced to billing with an upgrade hint;
  // admins bypass the plan check so they can inspect the surface.
  if (profile.role === "coach" && !(await coachCanUsePayments(user.id))) {
    redirect("/coach/settings/billing?upgrade=payments");
  }

  const [services, invoices, clients] = await Promise.all([
    dbListCoachServices(user.id),
    dbListCoachInvoices(user.id),
    listConnectedCustomers(user.id),
  ]);

  const clientOptions = clients.map((c) => ({ id: c.customerId, name: c.fullName }));

  return (
    <PageShell width="standard">
      <PageHeader
        eyebrow="Coach"
        title="Payments"
        backHref="/coach"
        backLabel="Coach home"
        description="Bill your clients and track what's been paid — right alongside their financial picture. You collect through your own payment link; Compound keeps the status."
        action={<IssueInvoiceButton clients={clientOptions} services={services} />}
      />

      <Alert variant="info" className="mb-6">
        Compound doesn&apos;t process the payment — it tracks the invoice. Add your own
        payment link (PayPal, Venmo, etc.) to each invoice, then mark it paid once the
        money lands.
      </Alert>

      <section className="mb-10">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">Invoices</h2>
        <InvoicesList initialInvoices={invoices} />
      </section>

      <section className="mb-10">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">Service &amp; Retainers</h2>
        <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-4 leading-relaxed max-w-2xl">
          Save the packages you offer so you can bill them in one click. A recurring
          retainer auto-generates a fresh invoice each cycle and reminds your client —
          you still collect through your own link.
        </p>
        <ServicesManager initialServices={services} />
      </section>
    </PageShell>
  );
}
