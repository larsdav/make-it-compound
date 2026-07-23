import type { ReactNode } from "react";
import Link from "next/link";
import { TRIAL_DAYS } from "@/schemas/domain/subscription";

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
  /** ISO date the article first shipped (from git history) — feeds the
   *  Article JSON-LD's required datePublished. Set it when adding an article. */
  publishedAt: string;
  title:    string;
  category: HelpCategory;
  summary:  string;
  body:     ReactNode;
}

export type HelpCategory =
  | "Getting Started"
  | "Budgeting & Features"
  | "Account & Security"
  | "Coaching"
  | "Billing"
  | "Data & Privacy";

export const CATEGORY_ORDER: HelpCategory[] = [
  "Getting Started",
  "Budgeting & Features",
  "Account & Security",
  "Coaching",
  "Billing",
  "Data & Privacy",
];

export const ARTICLES: HelpArticle[] = [
  // ── Getting started ──────────────────────────────────────────────────────
  {
    slug:     "getting-started",
    publishedAt: "2026-05-22",
    title:    "Welcome to Compound",
    category: "Getting Started",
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
    publishedAt: "2026-05-22",
    title:    "Connecting a Bank Account",
    category: "Getting Started",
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
    publishedAt: "2026-05-22",
    title:    "I Didn't Receive My Sign-In Email",
    category: "Account & Security",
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
    publishedAt: "2026-05-22",
    title:    "Turning on Two-Factor Authentication",
    category: "Account & Security",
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
    publishedAt: "2026-05-22",
    title:    "Managing Devices That Are Signed In",
    category: "Account & Security",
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
    publishedAt: "2026-05-22",
    title:    "Deleting Your Account",
    category: "Account & Security",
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
    publishedAt: "2026-05-22",
    title:    "Connecting with a Coach",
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
    publishedAt: "2026-05-22",
    title:    "Billing and Subscription",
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
          New accounts start a {TRIAL_DAYS}-day free trial at checkout — a card is
          required to start, but you&apos;re not charged until the trial ends, and you
          can cancel anytime before then. The trial gives you full access to every
          feature. We&apos;ll send a reminder a few days before it ends so you
          can decide whether to stay subscribed.
        </p>
        <h3>Plans</h3>
        <p>
          Two billing cycles — monthly or annual — across two tiers, Base and
          Compound Plus. Annual saves roughly 17% per month versus paying
          monthly. Plus adds the advanced tools (Ask Compound AI, investment
          analysis, the FIRE plan, the HSA vault, precision bank-powered bill
          tracking, tax export, and automatic home valuation); core budgeting,
          accounts, pattern-based subscription detection, and monthly reports
          are included on Base.
        </p>
        <h3>Managing Your Subscription</h3>
        <p>
          Settings → Billing shows your current plan, next renewal date, and
          payment method. From there you can:
        </p>
        <ul>
          <li>Upgrade from monthly to annual.</li>
          <li>Update your payment method (billing is handled by Paddle, our Merchant of Record; the change happens in Paddle&apos;s secure billing portal).</li>
          <li>Cancel — takes effect at the end of your current paid period; you keep access through that date.</li>
        </ul>
        <h3>Coach-Sponsored Subscriptions</h3>
        <p>
          Coaches on Compound for Coaches can <strong>sponsor</strong> your seat —
          their plan covers your Compound subscription and you never see a bill.
          Your billing page will show &ldquo;Covered by your coach&rdquo; while a
          sponsorship is active. If the sponsorship ends — your coach stops
          sponsoring, cancels their plan, or your connection ends — you get a
          14-day grace period to start your own subscription. Your data is never
          touched either way.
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
    publishedAt: "2026-05-22",
    title:    "Exporting Your Data",
    category: "Data & Privacy",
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
    publishedAt: "2026-05-22",
    title:    "How We Protect Your Data",
    category: "Data & Privacy",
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
          <li>Sign-in is via magic link sent to your email by default. An account password is optional (more than 10 characters with mixed case, a number, and a symbol required) — and changing it requires the current one.</li>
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
          <li>Webhook signatures from Plaid and Paddle are verified before any data is processed.</li>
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

  // ── Budgeting & features ─────────────────────────────────────────────────
  {
    slug:     "safe-to-spend",
    publishedAt: "2026-05-26",
    title:    "What Is Safe to Spend?",
    category: "Budgeting & Features",
    summary:  "How Compound calculates the dollars you can actually spend this month without breaking your plan.",
    body: (
      <>
        <p>
          <strong>Safe to Spend</strong> is the green (or red) number on your dashboard
          that answers the question every budget user actually asks:{" "}
          <em>&ldquo;Is it ok if I spend $40 on dinner tonight?&rdquo;</em>
        </p>
        <h3>The Math</h3>
        <p>It&apos;s your income this month, minus everything that&apos;s already committed:</p>
        <ul>
          <li><strong>Income this month</strong> — paychecks and other income deposits already received.</li>
          <li><strong>− Spent so far</strong> — every outflow since the 1st of the month, transfers excluded.</li>
          <li><strong>− Upcoming bills</strong> — recurring charges Compound expects to land before month-end that haven&apos;t hit yet.</li>
          <li><strong>− Goal commitments</strong> — the monthly contribution implied by each active savings goal&apos;s target + deadline.</li>
        </ul>
        <p>
          Whatever&apos;s left is divided across the days remaining in the month to give
          you a <strong>per-day pace</strong> — the most actionable framing. If you spend less
          than your daily pace, the next day&apos;s pace goes up.
        </p>
        <h3>Why It Goes Negative</h3>
        <p>
          A negative Safe to Spend means you&apos;ve committed more this month than you&apos;ve
          earned. That&apos;s the signal to either trim a goal contribution, postpone a
          discretionary purchase, or revisit a budget category that&apos;s creeping up.
        </p>
        <p>
          See also: <Link href="/help/rollover-budgets">how rollover budgets work</Link>{" "}
          for a related way to handle irregular spending.
        </p>
      </>
    ),
  },
  {
    slug:     "rollover-budgets",
    publishedAt: "2026-05-26",
    title:    "Rollover Budgets — Carrying Unspent Money Forward",
    category: "Budgeting & Features",
    summary:  "When to turn on rollover for a budget category, and how the math works month over month.",
    body: (
      <>
        <p>
          By default, every budget category resets at the start of each month. If you
          budgeted $100 for car maintenance and spent $0, you start next month back at $100.
        </p>
        <p>
          Turn on <strong>Rollover</strong> for a category, and any <em>unspent</em> balance
          carries forward as a credit. A $100 car-maintenance budget with $0 spent rolls
          into next month as <strong>$100 budgeted + $100 carried = $200 available</strong>.
        </p>
        <h3>When Rollover Is the Right Call</h3>
        <ul>
          <li><strong>Irregular categories</strong> — car repairs, vet visits, holiday gifts, annual subscriptions. The spend is real but doesn&apos;t hit every month.</li>
          <li><strong>Sinking funds</strong> — saving up for a known future expense (camp, tires, the big trip) by budgeting a steady monthly amount that accumulates.</li>
          <li><strong>Categories where overspending one month is normal</strong> — if your grocery budget naturally varies $50 month-to-month, rollover smooths it.</li>
        </ul>
        <h3>When to Leave It Off</h3>
        <ul>
          <li><strong>Reset-monthly categories</strong> — rent, mortgage, utilities. The bill is the bill; unspent room from one month isn&apos;t bonus money.</li>
          <li><strong>Habit-shaping categories</strong> — restaurants, coffee, shopping. If the goal is to spend less, rolling unspent money forward weakens the constraint.</li>
        </ul>
        <h3>One Important Guarantee</h3>
        <p>
          Overspending <em>never</em> rolls forward as a debt. If you spent $150 on a $100
          rollover budget, next month starts fresh at $100 — you don&apos;t owe $50 against
          it. We&apos;re here to help you build good habits, not punish a one-off splurge.
        </p>
      </>
    ),
  },
  {
    slug:     "recurring-detection",
    publishedAt: "2026-05-26",
    title:    "How Compound Detects Subscriptions",
    category: "Budgeting & Features",
    summary:  "What counts as recurring, how price hikes and cancellations are flagged, and how to fix detection mistakes.",
    body: (
      <>
        <p>
          The <Link href="/app/subscriptions">Subscriptions page</Link> shows every
          charge that repeats on a rhythm — streaming services, gym memberships,
          insurance, domain renewals. Compound finds them by pattern, not by a fixed
          merchant list.
        </p>
        <h3>What Gets Detected</h3>
        <ul>
          <li><strong>Monthly</strong> — a merchant that appears in 3 or more of the last 6 months. Amount can drift (Netflix bumping $14.99 → $15.49 still counts).</li>
          <li><strong>Quarterly</strong> — a merchant with the same dollar amount appearing in two months that are 2–4 months apart. Catches Costco renewals, insurance, domain bills.</li>
          <li><strong>Weekly / biweekly</strong> — when you mark a merchant as recurring manually with a sub-monthly cadence.</li>
        </ul>
        <p>
          Detection needs at least <strong>3 months of transaction history</strong> to
          spot most patterns. If you just connected a bank, expect the list to fill in
          over a few weeks.
        </p>
        <h3>Sharper Detection on Compound Plus</h3>
        <p>
          On <strong>Compound Plus</strong>, Compound additionally reads your
          bank&apos;s own recurring-payments stream through Plaid — exact
          next-charge dates and amounts, first-charge catches for brand-new
          subscriptions, and bank-confirmed cancellation signals — layered on
          top of the pattern engine described above. Base plans use the pattern
          engine alone.
        </p>
        <h3>Price-Hike Flagging</h3>
        <p>
          When the most recent month&apos;s average charge for a subscription is{" "}
          <strong>10% AND $1+ above the median of the prior five months</strong>, the row
          gets a price-change badge so you can decide to downgrade, cancel, or accept it.
          The top of the page rolls these up into a &ldquo;Found money&rdquo; total.
        </p>
        <h3>&ldquo;Possibly cancelled&rdquo; flagging</h3>
        <p>
          If a subscription hasn&apos;t charged within roughly 1.5× its normal cadence,
          Compound marks it <strong>stale</strong> — likely cancelled. Stale subs are
          excluded from your monthly total but stay on the list so you can restore them if
          they were just delayed.
        </p>
        <h3>Fixing Detection</h3>
        <ul>
          <li><strong>Wrong merchant flagged?</strong> Hit Exclude to remove it from the list permanently.</li>
          <li><strong>Real subscription missing?</strong> Find it under &ldquo;Other recent merchants&rdquo; and hit Include.</li>
          <li><strong>Wrong cadence?</strong> Use the frequency dropdown on each row — your override sticks across future re-detection runs.</li>
        </ul>
      </>
    ),
  },
  {
    slug:     "categorization-rules",
    publishedAt: "2026-05-26",
    title:    "How Auto-Categorization Learns",
    category: "Budgeting & Features",
    summary:  "How correcting one transaction teaches Compound to handle similar ones automatically.",
    body: (
      <>
        <p>
          Every transaction lands with a best-guess category. When a guess is wrong and
          you fix it, Compound remembers — for that merchant, for everyone in your
          household, forever (until you change it again).
        </p>
        <h3>The Mechanism</h3>
        <ol>
          <li>You open a transaction and change its category — say, &ldquo;Trader Joe&apos;s&rdquo; from Shopping to Groceries.</li>
          <li>Compound saves a <strong>rule</strong> tying that merchant to Groceries, scoped to your household so your spouse benefits too.</li>
          <li>Past transactions from the same merchant get re-categorized to Groceries in one pass.</li>
          <li>Future transactions from that merchant skip the guesser entirely and go straight to Groceries.</li>
        </ol>
        <h3>Why Some Categories Show ✨ Check Category</h3>
        <p>
          When the AI categorizer isn&apos;t confident, the row gets a subtle{" "}
          <strong>✨ Check category</strong> badge. It&apos;s a hint that this is a good
          one to review — your correction will teach the system. The badge clears the
          moment you confirm or change the category.
        </p>
        <h3>Bulk Fixes</h3>
        <p>
          On the Transactions page, multi-select rows with the checkbox column and use the
          bulk action bar to apply one category to all of them. Each gets a rule, so the
          knowledge sticks.
        </p>
        <h3>Managing Rules</h3>
        <p>
          Browse and prune saved rules at{" "}
          <Link href="/app/settings/rules">Settings → Rules</Link>. Stale rules from
          merchants you no longer use are safe to delete.
        </p>
      </>
    ),
  },
  {
    slug:     "round-ups",
    publishedAt: "2026-05-26",
    title:    "The Weekly Round-Up Card",
    category: "Budgeting & Features",
    summary:  "What &ldquo;you would have saved&rdquo; means, and how to actually move that money to a goal.",
    body: (
      <>
        <p>
          The round-up card on your dashboard shows the cents you would have saved this
          week if every purchase had been rounded up to the next whole dollar — the
          classic &ldquo;keep the change&rdquo; mechanic from older banking apps.
        </p>
        <h3>How the Number Is Calculated</h3>
        <ul>
          <li>Pull every outflow from the last 7 days, transfers excluded.</li>
          <li>For each, take the gap between the amount and the next whole dollar — a $4.62 coffee yields 38¢.</li>
          <li>Sum across the week.</li>
        </ul>
        <h3>Applying It</h3>
        <p>
          Tap <strong>Apply</strong> on the card and pick one of your active goals. The
          round-up total is logged as a contribution to that goal — no real money moves,
          no transfer fees, no bank API. It&apos;s a mental commitment that you&apos;ll
          send the equivalent amount to that savings account on your next paycheck.
        </p>
        <p>
          The card hides automatically when the total is $0 or when you have no active
          goals to apply it to.
        </p>
      </>
    ),
  },
  {
    slug:     "net-worth",
    publishedAt: "2026-05-26",
    title:    "Net Worth — What It Means and How It Updates",
    category: "Budgeting & Features",
    summary:  "How Compound calculates net worth, what counts as an asset vs a debt, and how often it refreshes.",
    body: (
      <>
        <p>
          Net worth is the single most important number for tracking long-term financial
          health. It answers <em>&ldquo;If I cashed out everything today and paid off
          everything I owe, how much would I have left?&rdquo;</em>
        </p>
        <h3>The Math</h3>
        <p><strong>Net worth = Assets − Debts</strong>, where:</p>
        <ul>
          <li><strong>Assets</strong> — checking, savings, investment account balances. Any manual account you&apos;ve added with a positive balance.</li>
          <li><strong>Debts</strong> — credit card balances, loan balances, mortgages. Any manual account you&apos;ve added with a debt balance.</li>
        </ul>
        <h3>When It Updates</h3>
        <ul>
          <li><strong>Connected accounts</strong> — balances refresh automatically when your bank tells Plaid they&apos;ve changed (usually within a few hours of any swipe clearing).</li>
          <li><strong>Manual accounts</strong> — update the balance yourself from the Accounts page whenever the number changes.</li>
          <li><strong>The dashboard hero number</strong> is the latest known balances, summed. The chart underneath uses a monthly snapshot taken at the start of each month so you can see trend over time.</li>
        </ul>
        <h3>Month-over-Month Delta</h3>
        <p>
          The little ▲ or ▼ next to net worth compares the current value to the most
          recent prior month&apos;s snapshot. If you only just connected accounts, the
          delta won&apos;t appear until you have at least one snapshot to compare against
          — that&apos;s normal.
        </p>
        <h3>What&apos;s Deliberately Excluded</h3>
        <p>
          We don&apos;t auto-include estimated home value, vehicle value, or other
          illiquid assets. If you want to track those, add a manual account with the value
          you choose to assign — and update it on a cadence that matches reality (annually
          for a house, when sold for a car).
        </p>
      </>
    ),
  },
  {
    slug:     "household-sharing",
    publishedAt: "2026-05-26",
    title:    "Sharing Compound with a Partner",
    category: "Budgeting & Features",
    summary:  "What gets shared inside a household, what stays private, and how to invite or leave.",
    body: (
      <>
        <p>
          A <strong>household</strong> in Compound lets you and a partner work from the
          same budget, goals, and dashboard without sharing one login. Each member keeps
          their own account and their own transaction history.
        </p>
        <h3>What Is Shared</h3>
        <ul>
          <li><strong>Budgets</strong> — one set of categories + limits, edited by either member.</li>
          <li><strong>Goals and debts</strong> — shared targets you can both contribute toward and watch the progress on.</li>
          <li><strong>Net-worth dashboard</strong> — assets and debts from both members&apos; connected accounts roll up into one number.</li>
          <li><strong>Categories and rules</strong> — taught once, applied for both.</li>
          <li><strong>Cash flow + analytics</strong> — combined across both members&apos; transactions.</li>
        </ul>
        <h3>What Stays Per-Person</h3>
        <ul>
          <li><strong>Connected bank accounts</strong> — owned by whoever connected them. Either person leaving the household keeps their own accounts and history.</li>
          <li><strong>Coach connections</strong> — each member connects to their own coach independently.</li>
          <li><strong>Subscriptions and recurring detection</strong> — based on each person&apos;s individual transaction pattern.</li>
          <li><strong>Profile + login + 2FA</strong> — never shared.</li>
        </ul>
        <h3>Inviting and Leaving</h3>
        <p>
          Send an invite from <Link href="/app/settings">Settings → Household</Link>.
          Your partner accepts via email, signs in, and the shared rollups appear
          immediately. Either of you can leave at any time — the leaver keeps their own
          accounts and transactions; the budgets/goals stay with the remaining member.
        </p>
      </>
    ),
  },
  {
    slug:     "goals-vs-debts",
    publishedAt: "2026-05-26",
    title:    "Goals vs Debts — When to Use Which",
    category: "Budgeting & Features",
    summary:  "How to decide whether something belongs as a savings goal or a debt to pay down.",
    body: (
      <>
        <p>
          The Goals &amp; Debts page tracks two different shapes of financial progress.
          They&apos;re kept separate because the math, the messaging, and the right
          decision-making framework are different.
        </p>
        <h3>Goals</h3>
        <p>A <strong>goal</strong> is something you&apos;re building <em>toward</em>:</p>
        <ul>
          <li>Emergency fund — typically 3–6 months of expenses in cash.</li>
          <li>House down payment, vacation, new car, baby fund, big surgery.</li>
          <li>Sinking funds for known annual expenses (insurance renewal, holiday gifts).</li>
        </ul>
        <p>
          You set a target dollar amount and an optional target date. Compound divides
          the gap by the months remaining to show you the implied monthly contribution
          — and folds that into your <Link href="/help/safe-to-spend">Safe to Spend</Link>{" "}
          so the dashboard reflects the commitment.
        </p>
        <h3>Debts</h3>
        <p>A <strong>debt</strong> is something you&apos;re paying <em>down</em>:</p>
        <ul>
          <li>Credit cards, auto loans, student loans, personal loans, medical debt.</li>
        </ul>
        <p>
          You enter the current balance, APR, and minimum payment. Compound calculates
          payoff timelines under <strong>avalanche</strong> (highest APR first — mathematically
          optimal) and <strong>snowball</strong> (smallest balance first — psychologically
          easier) so you can pick the approach that fits.
        </p>
        <h3>The Grey Area</h3>
        <p>
          A 0% APR balance transfer that needs to be paid off before the promo expires
          can sit in either column. Use it as a <em>debt</em> if you want the payoff
          tracking; use it as a <em>goal</em> if you want it to count against your Safe
          to Spend as a monthly commitment. Both work — the difference is mostly how it
          feels to look at.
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
