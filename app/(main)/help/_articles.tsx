import type { ReactNode } from "react";
import Link from "next/link";

/**
 * Help center article catalog. Each article is plain JSX so authoring is
 * cheap and the resulting HTML benefits from Next.js static rendering.
 *
 * Add a new article: append a HelpArticle to ARTICLES. The slug becomes
 * its URL at /help/<slug>. Keep slugs URL-safe and stable — they're
 * what users bookmark.
 *
 * Migration path: if/when content authoring needs to move out of code,
 * mirror this shape in Sanity (or any CMS) and swap the import without
 * touching the page renderers.
 */
export interface HelpArticle {
  slug:     string;
  title:    string;
  category: HelpCategory;
  summary:  string;
  body:     ReactNode;
}

export type HelpCategory =
  | "Getting started"
  | "Account & security"
  | "Coaching"
  | "Billing"
  | "Data & privacy";

export const CATEGORY_ORDER: HelpCategory[] = [
  "Getting started",
  "Account & security",
  "Coaching",
  "Billing",
  "Data & privacy",
];

export const ARTICLES: HelpArticle[] = [
  // ── Getting started ──────────────────────────────────────────────────────
  {
    slug:     "getting-started",
    title:    "Welcome to Compound",
    category: "Getting started",
    summary:  "What Compound is, what you can do here, and the fastest path to a useful first session.",
    body: (
      <>
        <p>
          Compound is the budgeting app for families who want to see where their money
          goes, build a plan that fits real life, and have a coach in their corner if
          they want one. The app is built around three ideas:
        </p>
        <ul>
          <li><strong>One place for your money.</strong> Connect your bank accounts and your day-to-day picture stays current automatically.</li>
          <li><strong>A plan that survives contact with reality.</strong> Categories, rules, goals, and budgets that adjust month over month.</li>
          <li><strong>Optional coaching.</strong> Connect a financial coach who can see your budget and help you stay on track. You stay in control of access at all times.</li>
        </ul>
        <h3>Your First 15 Minutes</h3>
        <ol>
          <li>Finish the onboarding wizard — it sets your starting income and household size.</li>
          <li>
            <Link href="/help/connect-bank">Connect a bank account</Link> through Plaid so your transactions start syncing.
          </li>
          <li>Open the Transactions page, scan the last few weeks, and confirm the auto-categorization looks right. Anything that landed in the wrong bucket can be fixed with a click.</li>
          <li>Set up <strong>auto-categorization rules</strong> from Settings → Rules. One rule (e.g., &ldquo;Trader Joe&apos;s&rdquo; → Groceries) saves you minutes every month.</li>
          <li>
            Build your first budget from the Budget tab. Most people start with last
            month&apos;s actual spending as the baseline, then tighten one or two categories.
          </li>
        </ol>
        <p>
          When something doesn&apos;t feel right, the fastest path to an answer is the
          search bar at the top of any portal page — it covers your transactions and
          accounts. For help with the app itself, browse the categories on the left of
          this page or <Link href="/contact">get in touch</Link>.
        </p>
      </>
    ),
  },
  {
    slug:     "connect-bank",
    title:    "Connecting a bank account",
    category: "Getting started",
    summary:  "How the bank connection works, what we can see, and how to disconnect at any time.",
    body: (
      <>
        <p>
          Compound uses <strong>Plaid</strong> — the same connection layer used by
          Venmo, Robinhood, Wise, and most other consumer finance apps — to securely
          link your bank.
        </p>
        <h3>What Happens When You Connect</h3>
        <ol>
          <li>Open Accounts → <strong>Add account</strong> from inside the app.</li>
          <li>A Plaid window opens. You enter your bank credentials there — never directly in Compound.</li>
          <li>Plaid gives us a limited access token. We use it to read your account balances and transactions.</li>
        </ol>
        <h3>What We Receive</h3>
        <ul>
          <li>Account names + the last four digits of account numbers (no full numbers).</li>
          <li>Current and available balances.</li>
          <li>Transaction history (merchant, amount, date, category).</li>
          <li>Account type and institution name.</li>
        </ul>
        <h3>What Plaid Never Shares with Us</h3>
        <ul>
          <li>Your bank username or password.</li>
          <li>Full account or routing numbers.</li>
          <li>Your Social Security number.</li>
        </ul>
        <h3>How Updates Work</h3>
        <p>
          Plaid notifies us automatically when new transactions are available — usually
          within a few hours of a swipe clearing. You don&apos;t have to refresh anything
          for transactions to appear. Balances also update along with each transaction
          sync. There&apos;s a manual <strong>Refresh balance</strong> button on the
          Accounts page for the rare case you want an immediate balance check;
          it&apos;s rate-limited and intelligently skips a Plaid call if the data is
          already current.
        </p>
        <h3>Disconnecting</h3>
        <p>
          Go to Accounts and click <strong>Disconnect</strong> on the institution.
          This revokes our access token, stops further data retrieval, and removes
          the connected accounts from your view. You can also manage app connections
          at <a href="https://my.plaid.com" target="_blank" rel="noopener noreferrer">my.plaid.com</a>{" "}
          to revoke at the Plaid level.
        </p>
        <h3>If a Connection Breaks</h3>
        <p>
          Banks occasionally require re-authentication (a password change, a 2FA
          challenge, a long idle period). When that happens you&apos;ll see a yellow
          banner at the top of the portal with a <strong>Reconnect</strong> button.
          Click it and walk through the Plaid prompt again — your transaction history
          is preserved.
        </p>
      </>
    ),
  },

  // ── Account & security ──────────────────────────────────────────────────
  {
    slug:     "magic-link-troubleshooting",
    title:    "I didn't receive my sign-in email",
    category: "Account & security",
    summary:  "Common reasons the magic-link email doesn't arrive and how to fix each one.",
    body: (
      <>
        <p>
          Magic-link emails are sent within a few seconds of you clicking{" "}
          <strong>Send sign-in link</strong>. If yours hasn&apos;t arrived in 2-3
          minutes, walk through these checks in order:
        </p>
        <ol>
          <li>
            <strong>Check your spam / promotions folder.</strong> Search for{" "}
            <em>makeitcompound</em>. If you find one there, mark it &ldquo;Not spam&rdquo; or
            drag it to your inbox so the next one routes correctly.
          </li>
          <li>
            <strong>Did you request more than once in a row?</strong> For your
            protection, we throttle sign-in link requests to one per minute per email
            address. If you submitted twice quickly, only the first email was sent.
            Wait a minute and try once.
          </li>
          <li>
            <strong>Are you using the right email?</strong> Double-check that the
            email you&apos;re entering matches the one you used to create your
            account.
          </li>
          <li>
            <strong>Did the link come from a different sender?</strong> Some users
            search for &ldquo;Compound&rdquo; and only find their stock-trading platform emails.
            Search by sender address — links come from <code>noreply@makeitcompound.com</code>.
          </li>
        </ol>
        <p>
          Still nothing after 5 minutes? <Link href="/contact">Get in touch</Link>{" "}
          with the email address you tried and we&apos;ll dig in.
        </p>
      </>
    ),
  },
  {
    slug:     "two-factor-authentication",
    title:    "Turning on two-factor authentication",
    category: "Account & security",
    summary:  "How to enable an authenticator app and what your recovery codes do.",
    body: (
      <>
        <p>
          Two-factor authentication (2FA) adds a second layer of protection so
          someone with just your email can&apos;t sign in as you. We strongly
          recommend turning it on for any account that holds financial data.
        </p>
        <h3>Enabling 2FA</h3>
        <ol>
          <li>Go to <strong>Settings → Security</strong>.</li>
          <li>Click <strong>Set up authenticator app</strong>.</li>
          <li>
            Scan the QR code with an authenticator app — Google Authenticator,
            Authy, 1Password, Bitwarden, and most password managers all support
            this. Enter the 6-digit code to confirm.
          </li>
          <li>
            <strong>Save your recovery codes.</strong> You&apos;ll see eight one-time
            codes. Copy them to your password manager or print them. Each code lets
            you sign in once if you lose access to your authenticator app.
          </li>
        </ol>
        <h3>What if I Lose My Phone?</h3>
        <p>
          On the sign-in page, after entering your email and clicking the magic link,
          you&apos;ll be asked for a 6-digit code from your authenticator. If you
          can&apos;t access it, click <strong>Lost your device? Use a recovery code</strong>.
          Enter one of the eight codes you saved earlier. The code is consumed (it
          can&apos;t be reused) and we automatically remove your old authenticator
          enrollment so you can set up a new one immediately.
        </p>
        <h3>Running Low on Recovery Codes?</h3>
        <p>
          From Settings → Security, click <strong>Regenerate</strong>. We&apos;ll ask
          you to confirm with your authenticator first, then give you a fresh set of
          eight. Your old codes stop working immediately — make sure to save the new
          ones.
        </p>
      </>
    ),
  },
  {
    slug:     "active-sessions",
    title:    "Managing devices that are signed in",
    category: "Account & security",
    summary:  "Where to see your active sessions and how to sign out remotely.",
    body: (
      <>
        <p>
          Settings → Security shows every browser and device that&apos;s currently
          signed into your account, with the last activity time and rough location
          for each. Use it to:
        </p>
        <ul>
          <li>Confirm only you have access — anything you don&apos;t recognize, revoke immediately.</li>
          <li>Sign out a borrowed device you forgot to log out of.</li>
          <li>Sign out everywhere at once after a security concern, without losing access on your current device.</li>
        </ul>
        <p>
          The row for the device you&apos;re currently using is tagged{" "}
          <strong>This device</strong> and can&apos;t be revoked from itself — use
          the regular Sign out button at the top of the app instead.
        </p>
      </>
    ),
  },
  {
    slug:     "delete-account",
    title:    "Deleting your account",
    category: "Account & security",
    summary:  "Self-serve deletion with a 7-day grace period — no support ticket needed.",
    body: (
      <>
        <p>
          You can delete your account at any time without contacting us. Here&apos;s how:
        </p>
        <ol>
          <li>Sign in and go to <strong>Settings → Data &amp; privacy</strong>.</li>
          <li>Confirm with your authenticator app (a fresh MFA verification is required for destructive actions).</li>
          <li>Type the confirmation phrase and click <strong>Schedule deletion</strong>.</li>
        </ol>
        <h3>The 7-Day Grace Period</h3>
        <p>
          Once you confirm, your account enters a 7-day grace window. During that
          time you&apos;ll see a banner at the top of every page with a{" "}
          <strong>Cancel deletion</strong> button. You can change your mind any time
          before the 7 days are up and your account picks back up exactly where you
          left off.
        </p>
        <p>
          After 7 days, a background job runs that:
        </p>
        <ul>
          <li>Revokes every Plaid bank connection on your account.</li>
          <li>Deletes every record we hold for you across transactions, budgets, goals, debts, coach connections, sessions, notifications, and exports.</li>
          <li>Deletes your authentication record.</li>
          <li>Removes you from any email marketing lists.</li>
        </ul>
        <p>
          The only thing retained after deletion is the audit log (90 days), kept
          for SOC 2 compliance — it records that a deletion occurred but contains
          no personal data.
        </p>
        <h3>Want a Copy First?</h3>
        <p>
          Go to <Link href="/help/export-data">Export your data</Link> before
          starting the deletion flow. Exports are available as JSON or CSV and
          include every transaction, budget, goal, and account.
        </p>
      </>
    ),
  },

  // ── Coaching ─────────────────────────────────────────────────────────────
  {
    slug:     "connect-to-a-coach",
    title:    "Connecting with a coach",
    category: "Coaching",
    summary:  "How the coach code works and what your coach can and can't see.",
    body: (
      <>
        <p>
          If you&apos;re working with a Make It Compound coach (or you&apos;ve
          received an invitation from a coach who uses our platform), you can
          connect your account to theirs so they can support you with full
          context.
        </p>
        <h3>Two Ways to Connect</h3>
        <ul>
          <li>
            <strong>Coach sends you an invitation email.</strong> Click the link in
            the email, create your account through it, and the connection happens
            automatically when you finish signing up.
          </li>
          <li>
            <strong>You enter the coach&apos;s code.</strong> Every approved coach
            has a code that looks like <code>MIC-AB12CD</code>. Go to{" "}
            <strong>Settings → Coach</strong>, paste it in, and confirm.
          </li>
        </ul>
        <h3>What Your Coach Can See</h3>
        <p>
          Read-only access to your budget, transactions, accounts, goals, and debts —
          the same view you see in your own dashboard.
        </p>
        <h3>What Your Coach Cannot Do</h3>
        <ul>
          <li>Create, edit, or delete anything in your account.</li>
          <li>Move money, change settings, or take any action on your behalf.</li>
          <li>See another coach&apos;s clients, or see your data after you disconnect.</li>
          <li>Read coach-private session notes is one-way — coaches keep their own notes about each client, but you cannot read those notes and they cannot share them with you through the platform.</li>
        </ul>
        <h3>Transparency Log</h3>
        <p>
          Every time your coach views your data, the access is recorded in your
          settings. You can see exactly when they looked and what they accessed.
          No surprises.
        </p>
        <h3>Disconnecting</h3>
        <p>
          Go to <strong>Settings → Coach</strong> and click{" "}
          <strong>Disconnect</strong>. The connection ends immediately and your
          coach loses access on their next request. Your data stays with you. If
          you want to reconnect later, your coach can send a new invitation.
        </p>
      </>
    ),
  },

  // ── Billing ──────────────────────────────────────────────────────────────
  {
    slug:     "billing-and-subscription",
    title:    "Billing and subscription",
    category: "Billing",
    summary:  "Trial, paid plans, what's included, and how to cancel.",
    body: (
      <>
        <p>
          Compound is offered on a free trial followed by a paid subscription.
          Current pricing is on the <Link href="/pricing">pricing page</Link>.
        </p>
        <h3>The Free Trial</h3>
        <p>
          Every new account gets a 14-day free trial automatically — no credit
          card required to start. The trial gives you full access to every
          feature. We&apos;ll send a reminder a few days before it ends so you
          can decide whether to subscribe.
        </p>
        <h3>Plans</h3>
        <p>
          Two paid options: monthly or annual. Annual is roughly 25% cheaper
          per month if you want to commit. Both unlock the same features —
          there&apos;s no feature gating between them.
        </p>
        <h3>Managing Your Subscription</h3>
        <p>
          Settings → Billing shows your current plan, next renewal date, and
          payment method. From there you can:
        </p>
        <ul>
          <li>Upgrade from monthly to annual.</li>
          <li>Update your payment method (we use Stripe; the change happens in Stripe&apos;s secure billing portal).</li>
          <li>Cancel — takes effect at the end of your current paid period; you keep access through that date.</li>
        </ul>
        <h3>Coach Connection Includes the App</h3>
        <p>
          If you connect to a coach who pays for the Compound for Coaches platform,
          your Compound app subscription is included for as long as you&apos;re
          connected — you don&apos;t pay separately while the coach connection is
          active. If the coach connection ends or their subscription lapses,
          you&apos;ll need your own subscription to keep using the app.
        </p>
        <h3>Payment Problems</h3>
        <p>
          If a charge fails, we&apos;ll email you and put your account in a brief
          grace period during which you can still sign in to fix the payment
          method. After the grace period without a successful payment, portal
          access is limited to the billing page until the issue is resolved. Your
          data stays intact through this process.
        </p>
      </>
    ),
  },

  // ── Data & privacy ───────────────────────────────────────────────────────
  {
    slug:     "export-data",
    title:    "Exporting your data",
    category: "Data & privacy",
    summary:  "Download a full copy of your account as JSON or CSV.",
    body: (
      <>
        <p>
          You own your data. Compound lets you export a complete copy of every
          record we hold for your account, including transactions older than two
          years that live in cold storage.
        </p>
        <h3>How to Request an Export</h3>
        <ol>
          <li>Sign in and go to <strong>Settings → Data &amp; privacy</strong>.</li>
          <li>Choose JSON or CSV. JSON preserves the structured shape; CSV is friendlier for spreadsheets.</li>
          <li>Click <strong>Request export</strong> and confirm with your authenticator app.</li>
        </ol>
        <p>
          We generate the file in the background — usually within a few minutes.
          When it&apos;s ready you&apos;ll get an email with a secure download link
          that expires after 7 days. You&apos;ll need to be signed in to download.
        </p>
        <h3>What&apos;s Included</h3>
        <ul>
          <li>Profile + subscription info (plan, status, renewal date).</li>
          <li>Connected accounts (with last-four mask, never full numbers).</li>
          <li>Every transaction we have on record — including archived ones older than two years.</li>
          <li>Categories, category rules, transaction splits.</li>
          <li>Budgets, goals + contributions, debts.</li>
          <li>Net-worth snapshots and monthly summaries.</li>
          <li>Coach connections and household membership.</li>
          <li>Notifications history.</li>
        </ul>
        <h3>What&apos;s Deliberately Not Included</h3>
        <ul>
          <li>Encrypted security data (PBKDF2 hashes of recovery codes, encrypted Plaid access tokens) — useless out of context and sensitive.</li>
          <li>Audit logs and active-session telemetry — security-sensitive.</li>
        </ul>
        <h3>Rate Limits</h3>
        <p>
          Up to 3 export requests per 24 hours, and one in progress at a time. If
          you hit the limit, wait an hour and try again.
        </p>
      </>
    ),
  },
  {
    slug:     "security-model",
    title:    "How we protect your data",
    category: "Data & privacy",
    summary:  "The technical and operational protections behind Compound.",
    body: (
      <>
        <p>
          Compound holds sensitive financial data, so we take security seriously and
          design for the assumption that something will eventually go wrong somewhere
          and the rest of the system needs to hold.
        </p>
        <h3>Storage</h3>
        <ul>
          <li>Data is stored in <strong>Cloudflare D1</strong> (encrypted in transit and at rest, U.S. region, ISO 27001 + SOC 2 Type II).</li>
          <li>Authentication is handled by <strong>Supabase Auth</strong> — separate from your financial data, so an authentication-side compromise alone doesn&apos;t expose financial records.</li>
          <li>Sensitive values (Plaid access tokens, coach-private notes, the last-four account mask) are encrypted at the application layer with AES-256-GCM before they touch the database.</li>
        </ul>
        <h3>Authentication</h3>
        <ul>
          <li>No passwords — sign-in is via magic link or 6-digit code sent to your email.</li>
          <li>Two-factor authentication (TOTP) available to every user.</li>
          <li>Step-up re-verification required for destructive actions (account deletion, regenerating recovery codes, signing out all devices).</li>
          <li>Active sessions are visible to you and individually revokable.</li>
          <li>Two-hour idle timeout on the portal — leaving a laptop open eventually requires re-signing in.</li>
        </ul>
        <h3>Access</h3>
        <ul>
          <li>Every database query is scoped to your authenticated user id, server-side. One user&apos;s data can&apos;t be accessed through another user&apos;s session.</li>
          <li>Coach access is opt-in, read-only, transparently logged, and revokable from your settings.</li>
          <li>Administrator access is limited to one identity, scoped, and logged. Coach-private session notes are inaccessible even to the platform administrator.</li>
        </ul>
        <h3>Bank Connections</h3>
        <ul>
          <li>Bank credentials never touch our servers — they go directly to Plaid.</li>
          <li>We receive an access token, encrypted before storage, that can only retrieve balances and transactions — not move money or change anything at your bank.</li>
          <li>Disconnecting from Settings → Accounts revokes the token within seconds.</li>
        </ul>
        <h3>Operations</h3>
        <ul>
          <li>Webhook signatures from Plaid and Stripe are verified before any data is processed.</li>
          <li>Anomaly detection runs continuously — unusual sign-in patterns or read volumes alert the admin.</li>
          <li>Daily automated database integrity checks. Append-only audit log of every administrative or coach access.</li>
          <li>Account deletion is fully automated after a 7-day grace period; no manual support ticket required to ensure timely erasure.</li>
        </ul>
        <p>
          For the deeper detail, see our <Link href="/privacy">Privacy Policy</Link>{" "}
          and <Link href="/terms">Terms</Link>.
        </p>
      </>
    ),
  },
];

export function articleBySlug(slug: string): HelpArticle | undefined {
  return ARTICLES.find((a) => a.slug === slug);
}

export function articlesByCategory(): Map<HelpCategory, HelpArticle[]> {
  const map = new Map<HelpCategory, HelpArticle[]>();
  for (const cat of CATEGORY_ORDER) map.set(cat, []);
  for (const a of ARTICLES) {
    const arr = map.get(a.category);
    if (arr) arr.push(a);
  }
  return map;
}
