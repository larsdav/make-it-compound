import type { Metadata } from "next";
import Link from "next/link";
import Heading from "@/components/ui/Heading";
import TextLink from "@/components/ui/TextLink";
import { SITE_URL } from "@/lib/constants";

export const metadata: Metadata = {
  alternates: { canonical: "/delete-account" },
  title: "Delete Your Account",
  description:
    "How to request deletion of your Make It Compound (Compound) account and data, what is deleted, and what is retained.",
  openGraph: { url: `${SITE_URL}/delete-account` },
};

const LAST_UPDATED = "June 18, 2026";
const CONTACT_EMAIL = "hello@makeitcompound.com";
const GRACE_DAYS = 7;

export default function DeleteAccount() {
  return (
    <div className="bg-brand-cream min-h-screen">
      {/* ── Slim header ── */}
      <div className="bg-white border-b border-stone-200">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <TextLink href="/" className="text-sm mb-4 inline-block">
            ← Make It Compound
          </TextLink>
          <Heading level={1}>
            Delete Your Account
          </Heading>
          <p className="text-gray-500 text-sm mt-2">Last updated: {LAST_UPDATED}</p>
        </div>
      </div>

      {/* ── Body ── */}
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-16">
        <div className="bg-white rounded-2xl shadow-sm p-8 lg:p-12">
          <div className="border-l-4 border-brand-gold bg-brand-gold/5 rounded-r-2xl px-6 py-5 mb-10">
            <p className="text-brand-black font-semibold text-base leading-relaxed">
              This page explains how to request deletion of your{" "}
              <strong>Make It Compound</strong> account (the{" "}
              <strong>Compound</strong> app, developed by Make It Compound) and
              the data associated with it.
            </p>
          </div>

          <div className="prose prose-slate max-w-none prose-headings:font-bold prose-headings:text-brand-black prose-a:text-brand-green prose-a:no-underline hover:prose-a:underline prose-strong:text-brand-black">
            {/* 1. In-app deletion */}
            <h2>1. Delete from inside the app (recommended)</h2>
            <p>
              You can request deletion yourself at any time, on mobile or web —
              no need to email us:
            </p>
            <ol>
              <li>Open the Compound app (or sign in at makeitcompound.com).</li>
              <li>
                Go to <strong>Settings → Account</strong>.
              </li>
              <li>
                Tap <strong>Delete My Account</strong>.
              </li>
              <li>
                Type the confirmation phrase{" "}
                <span className="font-mono">delete my account</span> and confirm.
                You may be asked to re-verify your identity first.
              </li>
            </ol>
            <p>
              Your account is then <strong>scheduled for deletion</strong>. We
              wait {GRACE_DAYS} days before permanently erasing your data, and we
              email you a confirmation. You can{" "}
              <strong>cancel the deletion</strong> any time during that window by
              signing back in. After the {GRACE_DAYS}-day grace period the erase
              runs automatically and cannot be undone.
            </p>

            {/* 2. Request by email */}
            <h2>2. Request deletion by email</h2>
            <p>
              If you can&apos;t access the app, email us from the address on your
              account and we&apos;ll process the deletion for you:
            </p>
            <p>
              <a href={`mailto:${CONTACT_EMAIL}?subject=Account%20deletion%20request`}>
                {CONTACT_EMAIL}
              </a>
            </p>
            <p>
              Please use the subject line{" "}
              <strong>&ldquo;Account deletion request&rdquo;</strong>. We may ask
              you to verify ownership of the account before deleting it. We aim to
              action emailed requests within {GRACE_DAYS} days.
            </p>

            {/* 3. What is deleted */}
            <h2>3. What data is deleted</h2>
            <p>
              When the deletion completes, we permanently erase all personal and
              financial data tied to your account, including:
            </p>
            <ul>
              <li>Your profile and login credentials</li>
              <li>All transactions and financial history</li>
              <li>All accounts, budgets, goals, and debts</li>
              <li>
                All linked bank connections — these are disconnected and the bank
                access tokens are revoked
              </li>
              <li>
                Any active subscription is cancelled with our payment processor as
                part of deletion
              </li>
              <li>
                For coaches: your coaching profile and your connections to clients
              </li>
            </ul>

            {/* 4. What is retained */}
            <h2>4. What data is retained, and for how long</h2>
            <p>
              A small amount of data is kept after deletion, only where we are
              legally required to or for security and fraud-prevention purposes.
              This data is not used to identify you for any other purpose:
            </p>
            <ul>
              <li>
                <strong>Security &amp; audit logs.</strong> Tamper-evident
                security records are retained for up to{" "}
                <strong>90 days</strong>, then moved to cold archival storage,
                under our legal-obligation and legitimate-interest basis.
              </li>
              <li>
                <strong>Billing &amp; tax records.</strong> Invoices and payment
                records required by law are retained by us and our payment
                processor for the period required by applicable financial
                regulations (typically up to 7 years).
              </li>
              <li>
                <strong>Backups.</strong> Residual copies in encrypted backups are
                purged on our normal backup-rotation cycle.
              </li>
            </ul>
            <p>
              Once these retention periods elapse, the remaining records are
              permanently removed.
            </p>

            {/* 5. More info */}
            <h2>5. More information</h2>
            <p>
              For full detail on how we handle your data, see our{" "}
              <Link href="/privacy">Privacy Policy</Link>. Questions about
              deletion can be sent to{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
