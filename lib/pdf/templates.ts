/**
 * HTML templates for server-rendered PDFs.
 *
 * Each function returns a self-contained HTML document (head + body + inline
 * CSS) that Browser Rendering will turn into a PDF. Brand colors live in
 * BRAND_CSS so all PDFs share the same look.
 *
 * Server-side only. Never insert user-provided strings into the HTML without
 * escapeHtml().
 */

import type { MonthlyReport } from "@/lib/reports/monthly";
import { brand, lightTokens } from "@/lib/brand";
import { copy } from "@/lib/copy";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Colors are pulled from the canonical brand tokens (lib/brand.ts) so PDFs can
// never drift from the brand sheet — change a token, every PDF follows.
const BRAND_CSS = `
  :root {
    --brand-green: ${brand.evergreen};
    --brand-black: ${brand.ink};
    --ink-soft:    ${brand.inkTint80};
    --ink-mute:    ${brand.sage};
    --paper-soft:  ${brand.offwhite};
    --line:        ${lightTokens.borderPrimary};
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
    font-size: 10pt;
    color: var(--brand-black);
    line-height: 1.4;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .band {
    background: var(--brand-green);
    color: #fff;
    border-radius: 8px;
    padding: 16px 20px;
    margin-bottom: 18px;
  }
  .band .eyebrow {
    font-size: 7pt;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    opacity: 0.85;
  }
  .band h1 {
    font-size: 18pt;
    font-weight: 700;
    margin: 4px 0 2px;
    line-height: 1.15;
  }
  .band .sub {
    font-size: 9pt;
    opacity: 0.9;
  }
  .band .right {
    float: right;
    text-align: right;
    font-size: 11pt;
    font-weight: 700;
  }
  .stats {
    display: flex;
    gap: 8px;
    margin-bottom: 18px;
  }
  .stat {
    flex: 1;
    background: var(--paper-soft);
    border-radius: 6px;
    padding: 10px 12px;
  }
  .stat .label {
    font-size: 7pt;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--ink-mute);
    font-weight: 700;
  }
  .stat .value {
    font-size: 13pt;
    font-weight: 700;
    margin-top: 4px;
  }
  h2 {
    font-size: 11pt;
    font-weight: 700;
    margin: 18px 0 8px;
    color: var(--brand-black);
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 9pt;
  }
  thead th {
    text-align: left;
    background: var(--paper-soft);
    color: var(--ink-mute);
    font-size: 7pt;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    font-weight: 700;
    padding: 6px 8px;
    border-bottom: 1px solid var(--line);
  }
  tbody td {
    padding: 5px 8px;
    border-bottom: 1px solid var(--line);
    color: var(--ink-soft);
  }
  tbody tr:nth-child(even) td { background: ${brand.paper}; }
  .right { text-align: right; }
  .muted { color: var(--ink-mute); }
  .footer {
    position: fixed;
    bottom: 8px;
    left: 0;
    right: 0;
    text-align: center;
    font-size: 7pt;
    color: var(--ink-mute);
  }
  .note {
    margin: 10px 0;
    padding-left: 8px;
    border-left: 2px solid var(--line);
  }
  .note .date {
    font-size: 8pt;
    font-weight: 700;
    color: var(--ink-soft);
    margin-bottom: 2px;
  }
  .note .body {
    font-size: 9pt;
    color: var(--ink-soft);
    white-space: pre-wrap;
  }
  .badge {
    display: inline-block;
    padding: 1px 6px;
    border-radius: 4px;
    font-size: 7pt;
    font-weight: 700;
    background: var(--paper-soft);
    color: var(--ink-mute);
  }
  .badge.on-track { background: ${brand.evergreenTint20}; color: ${brand.evergreen}; }
  .badge.off-track { background: ${brand.dangerSoft}; color: ${brand.danger}; }
  .badge.achieved { background: ${brand.evergreen}; color: #fff; }
`;

function fmtCents(cents: number, maxDigits = 0): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: maxDigits,
  }).format(cents / 100);
}

function page(title: string, body: string, footer?: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>${BRAND_CSS}</style>
</head>
<body>
${body}
${footer ? `<div class="footer">${escapeHtml(footer)}</div>` : ""}
</body>
</html>`;
}

// ─── Transaction monthly report ──────────────────────────────────────────────

export interface TransactionsMonthlyPdfInput {
  month: string;                                // "2026-05"
  monthLabel: string;                           // "May 2026"
  totalIncomeCents: number;
  totalSpendCents:  number;
  transactions: Array<{
    date: string;
    merchantOrName: string;
    categoryName: string;
    accountLabel: string;                       // "Checking ····1234" or "—"
    amountCents: number;                        // Plaid convention: positive = outflow
  }>;
}

export function renderTransactionsMonthlyHtml(input: TransactionsMonthlyPdfInput): string {
  const net = input.totalIncomeCents - input.totalSpendCents;
  const today = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

  const rows = input.transactions.map((t) => {
    const isIncome = t.amountCents < 0;
    const amount = isIncome
      ? `+${fmtCents(Math.abs(t.amountCents), 2)}`
      : fmtCents(t.amountCents, 2);
    return `<tr>
      <td>${escapeHtml(t.date)}</td>
      <td>${escapeHtml(t.merchantOrName)}</td>
      <td>${escapeHtml(t.categoryName)}</td>
      <td>${escapeHtml(t.accountLabel)}</td>
      <td class="right">${amount}</td>
    </tr>`;
  }).join("");

  const body = `
    <div class="band">
      <div class="right">${escapeHtml(today)}</div>
      <div class="eyebrow">${copy.brandName.toUpperCase()} · MONTHLY REPORT</div>
      <h1>${escapeHtml(input.monthLabel)}</h1>
    </div>
    <div class="stats">
      <div class="stat"><div class="label">Income</div><div class="value">${fmtCents(input.totalIncomeCents)}</div></div>
      <div class="stat"><div class="label">Expenses</div><div class="value">${fmtCents(input.totalSpendCents)}</div></div>
      <div class="stat"><div class="label">Net</div><div class="value">${fmtCents(net)}</div></div>
    </div>
    <h2>Transactions</h2>
    <table>
      <thead><tr>
        <th>Date</th><th>Merchant</th><th>Category</th><th>Account</th><th class="right">Amount</th>
      </tr></thead>
      <tbody>${rows || `<tr><td colspan="5" class="muted">No transactions in this month.</td></tr>`}</tbody>
    </table>
  `;

  return page(
    `Monthly Report · ${input.monthLabel}`,
    body,
    `${copy.brandName} · ${copy.tagline} · makeitcompound.com`,
  );
}

// ─── HSA reimbursement packet ────────────────────────────────────────────────

export interface HsaPacketPdfInput {
  generatedDate:     string;   // e.g. "Jul 21, 2026"
  unreimbursedCents: number;
  unreimbursedCount: number;
  reimbursedCents:   number;
  claims: Array<{
    serviceDate:  string;
    provider:     string;      // "—" when unknown
    amountCents:  number;
    status:       string;      // "Unreimbursed" | "Reimbursed <date>"
    hasReceipt:   boolean;
    notes:        string;      // "" when none
  }>;
}

/** The HSA vault evidence index — the claim ledger a reimbursement is
 *  defended with. Receipt files themselves stay in the app (auth-gated);
 *  this PDF records which claims are receipt-backed. */
export function renderHsaPacketHtml(input: HsaPacketPdfInput): string {
  const rows = input.claims.map((c) => `<tr>
      <td>${escapeHtml(c.serviceDate)}</td>
      <td>${escapeHtml(c.provider)}</td>
      <td class="right">${fmtCents(c.amountCents, 2)}</td>
      <td>${escapeHtml(c.status)}</td>
      <td>${c.hasReceipt ? "Yes" : "No"}</td>
      <td>${escapeHtml(c.notes)}</td>
    </tr>`).join("");

  const body = `
    <div class="band">
      <div class="right">${escapeHtml(input.generatedDate)}</div>
      <div class="eyebrow">${copy.brandName.toUpperCase()} · HSA REIMBURSEMENT PACKET</div>
      <h1>Qualified medical expenses paid out of pocket</h1>
    </div>
    <div class="stats">
      <div class="stat"><div class="label">Reimbursable today</div><div class="value">${fmtCents(input.unreimbursedCents)}</div></div>
      <div class="stat"><div class="label">Open claims</div><div class="value">${input.unreimbursedCount}</div></div>
      <div class="stat"><div class="label">Reimbursed to date</div><div class="value">${fmtCents(input.reimbursedCents)}</div></div>
    </div>
    <h2>Claims</h2>
    <table>
      <thead><tr>
        <th>Service date</th><th>Provider</th><th class="right">Amount</th>
        <th>Status</th><th>Receipt</th><th>Notes</th>
      </tr></thead>
      <tbody>${rows || `<tr><td colspan="6" class="muted">No claims recorded.</td></tr>`}</tbody>
    </table>
    <p class="muted">Amounts are the HSA-eligible portion of each expense as recorded by the
    account holder. Receipt images are stored with the corresponding transactions in
    ${escapeHtml(copy.brandName)}. This document is a record-keeping aid, not tax advice.</p>
  `;

  return page(
    "HSA Reimbursement Packet",
    body,
    `${copy.brandName} · ${copy.tagline} · makeitcompound.com`,
  );
}

// ─── Coach client snapshot ───────────────────────────────────────────────────

export interface ClientSnapshotPdfInput {
  clientName: string;
  totalAssetsCents: number;
  totalDebtCents:   number;
  totalBudgetedCents: number;
  accounts: Array<{ name: string; subtype: string; balanceCents: number }>;
  goals: Array<{
    name: string;
    emoji: string | null;
    currentCents: number;
    targetCents: number;
    pct: number;
    onTrack: boolean | null;
  }>;
  /** Last 6 months income vs expense (oldest → newest). Optional — when absent
   *  or empty the progress/trend section is omitted. */
  spendingTrend?: Array<{ month: string; income: number; expense: number }>;
  /** Pro-tier co-branding (white-label): the coach's practice name +
   *  tagline on the band/footer. Absent = plain Compound branding. */
  coachBrand?: { name: string; tagline: string | null } | null;
}

export function renderClientSnapshotHtml(input: ClientSnapshotPdfInput): string {
  const netWorth = input.totalAssetsCents - input.totalDebtCents;
  const today = new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

  const goalRows = input.goals.map((g) => {
    const status = g.pct >= 100
      ? `<span class="badge achieved">achieved</span>`
      : g.onTrack === false
      ? `<span class="badge off-track">off track</span>`
      : g.onTrack === true
      ? `<span class="badge on-track">on track</span>`
      : `<span class="badge">active</span>`;
    return `<tr>
      <td>${g.emoji ? escapeHtml(g.emoji) + " " : ""}${escapeHtml(g.name)}</td>
      <td>${fmtCents(g.currentCents)} / ${fmtCents(g.targetCents)}</td>
      <td>${Math.round(g.pct)}%</td>
      <td>${status}</td>
    </tr>`;
  }).join("");

  const accountRows = input.accounts.map((a) => `<tr>
    <td>${escapeHtml(a.name)}</td>
    <td class="muted">${escapeHtml(a.subtype)}</td>
    <td class="right">${fmtCents(a.balanceCents)}</td>
  </tr>`).join("");

  // 6-month income vs expense trend + the net (saved) per month — the
  // "how are they actually trending" story that complements the balance sheet.
  const trend = input.spendingTrend ?? [];
  const trendRows = trend.map((t) => {
    const net = t.income - t.expense;
    const label = new Date(t.month + "-01T12:00:00Z").toLocaleDateString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" });
    return `<tr>
      <td>${escapeHtml(label)}</td>
      <td class="right">${fmtCents(t.income)}</td>
      <td class="right">${fmtCents(t.expense)}</td>
      <td class="right">${net >= 0 ? "+" : "−"}${fmtCents(Math.abs(net))}</td>
    </tr>`;
  }).join("");

  const body = `
    <div class="band">
      <div class="right">Net Worth: ${fmtCents(netWorth)}</div>
      <div class="eyebrow">${input.coachBrand ? `${escapeHtml(input.coachBrand.name.toUpperCase())} · FINANCIAL SNAPSHOT` : `${copy.brandName.toUpperCase()} · FINANCIAL SNAPSHOT`}</div>
      <h1>${escapeHtml(input.clientName)}</h1>
      <div class="sub">${escapeHtml(today)}${input.coachBrand?.tagline ? ` · ${escapeHtml(input.coachBrand.tagline)}` : ""}</div>
    </div>
    <div class="stats">
      <div class="stat"><div class="label">Assets</div><div class="value">${fmtCents(input.totalAssetsCents)}</div></div>
      <div class="stat"><div class="label">Debt</div><div class="value">${fmtCents(input.totalDebtCents)}</div></div>
      <div class="stat"><div class="label">Budget / mo</div><div class="value">${fmtCents(input.totalBudgetedCents)}</div></div>
    </div>
    ${input.goals.length > 0 ? `
      <h2>Savings goals</h2>
      <table>
        <thead><tr><th>Goal</th><th>Saved / target</th><th>Progress</th><th>Status</th></tr></thead>
        <tbody>${goalRows}</tbody>
      </table>
    ` : ""}
    ${input.accounts.length > 0 ? `
      <h2>Accounts</h2>
      <table>
        <thead><tr><th>Account</th><th>Type</th><th class="right">Balance</th></tr></thead>
        <tbody>${accountRows}</tbody>
      </table>
    ` : ""}
    ${trend.length > 0 ? `
      <h2>6-month trend</h2>
      <table>
        <thead><tr><th>Month</th><th class="right">Income</th><th class="right">Spending</th><th class="right">Net saved</th></tr></thead>
        <tbody>${trendRows}</tbody>
      </table>
    ` : ""}
  `;

  return page(
    `Snapshot · ${input.clientName}`,
    body,
    input.coachBrand
      ? `Prepared by ${input.coachBrand.name} · Powered by ${copy.brandName} (makeitcompound.com) · Read-only data shared by the client with their coach.`
      : `Generated by ${copy.brandName} · ${copy.taglineCoach} · makeitcompound.com · Read-only data shared by the client with their coach.`,
  );
}

// ─── Compliance export ───────────────────────────────────────────────────────

export interface CompliancePdfInput {
  clientName: string | null;
  coachName:  string | null;
  rangeStart: string;
  rangeEnd:   string;
  notes: Array<{ sessionDate: string; createdAt: string; note: string }>;
  accessLog: Array<{ action: string; createdAt: string; metadata: Record<string, unknown> | null }>;
}

export function renderComplianceExportHtml(input: CompliancePdfInput): string {
  const notesHtml = input.notes.length === 0
    ? `<p class="muted"><em>No session notes in this window.</em></p>`
    : input.notes.map((n) => `
        <div class="note">
          <div class="date">${escapeHtml(n.sessionDate)}</div>
          <div class="body">${escapeHtml(n.note)}</div>
        </div>
      `).join("");

  const accessRows = input.accessLog.length === 0
    ? `<tr><td colspan="3" class="muted">No access events in this window.</td></tr>`
    : input.accessLog.map((e) => `<tr>
        <td>${escapeHtml(new Date(e.createdAt).toLocaleString("en-US", { timeZone: "UTC" }))}</td>
        <td>${escapeHtml(e.action)}</td>
        <td class="muted">${e.metadata ? escapeHtml(JSON.stringify(e.metadata)) : "—"}</td>
      </tr>`).join("");

  const body = `
    <div class="band">
      <div class="eyebrow">${copy.brandName.toUpperCase()} · COMPLIANCE EXPORT</div>
      <h1>${escapeHtml(input.clientName ?? "Client")}</h1>
      <div class="sub">Coach: ${escapeHtml(input.coachName ?? "—")} · Window: ${escapeHtml(input.rangeStart)} → ${escapeHtml(input.rangeEnd)}</div>
    </div>
    <h2>Session notes</h2>
    ${notesHtml}
    <h2>Access log</h2>
    <table>
      <thead><tr><th>When (UTC)</th><th>Action</th><th>Notes</th></tr></thead>
      <tbody>${accessRows}</tbody>
    </table>
  `;

  return page(
    `Compliance export · ${input.clientName ?? "Client"}`,
    body,
    `${copy.brandName} · Compliance export · generated ${new Date().toISOString()}`,
  );
}

// ─── Monthly family report ───────────────────────────────────────────────────

/**
 * Branded PDF of a monthly family report. Mirrors the on-screen
 * (/app/reports) + email content: header band, income/spent/saved stats,
 * top categories vs budget, biggest win, goal progress, health score, coach
 * insight, and next-month focus. Fed by the same MonthlyReport payload the
 * cron persists to R2, so the PDF can never contradict the dashboard.
 */
export function renderMonthlyReportPdfHtml(report: MonthlyReport, firstName: string): string {
  const net = report.totalIncomeCents - report.totalSpentCents;
  const generated = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

  const catRows = report.topCategories.length === 0
    ? `<tr><td colspan="3" class="muted">No tracked spending this month.</td></tr>`
    : report.topCategories.map((c) => {
        // Over/under only for CLASSIC users (showBudgetComparison) with a real
        // category budget — method users and unbudgeted classic categories have
        // no meaningful budget on the row (see monthly-report.ts). The flag also
        // suppresses a stale `budgets` row that outlived a method switch.
        const overUnder = (report.showBudgetComparison ?? true) && c.budgetedCents > 0
          ? (c.deltaCents > 0 ? `${fmtCents(c.deltaCents)} over budget` : `${fmtCents(-c.deltaCents)} under budget`)
          : "";
        return `<tr>
          <td>${escapeHtml(c.name)}</td>
          <td class="right">${fmtCents(c.spentCents)}</td>
          <td class="right muted">${escapeHtml(overUnder)}</td>
        </tr>`;
      }).join("");

  const winBlock = report.biggestWin
    ? `<div class="band" style="margin-top:6px;">
         <div class="eyebrow">🎉 Biggest win of the month</div>
         <div style="font-size:13pt; font-weight:700; margin:4px 0 2px;">${escapeHtml(report.biggestWin.title)}</div>
         <div class="sub">${escapeHtml(report.biggestWin.narrative)}</div>
       </div>`
    : "";

  const goalRows = report.goalProgress.length === 0
    ? `<p class="muted"><em>No active goals yet.</em></p>`
    : report.goalProgress.map((g) => {
        const pct = Math.max(0, Math.min(g.percent, 100));
        return `<div style="margin:8px 0;">
          <div style="display:flex; justify-content:space-between; font-size:9pt;">
            <span style="font-weight:700;">${escapeHtml(g.title)}</span>
            <span class="muted">${fmtCents(g.currentCents)} / ${fmtCents(g.targetCents)} · ${pct}%</span>
          </div>
          <div style="height:7px; background:var(--paper-soft); border-radius:4px; overflow:hidden; margin-top:3px;">
            <div style="height:7px; width:${pct}%; background:var(--brand-green); border-radius:4px;"></div>
          </div>
        </div>`;
      }).join("");

  const scoreLine = report.healthScore !== null
    ? `Budget health score: <strong>${report.healthScore}/100</strong>${
        report.prevHealthScore !== null && report.prevHealthScore !== report.healthScore
          ? ` (${report.healthScore > report.prevHealthScore ? "▲" : "▼"} ${Math.abs(report.healthScore - report.prevHealthScore)} vs last month)`
          : ""
      }`
    : `Your first budget health score lands soon.`;

  const coachBlock = report.coachInsight
    ? `<h2>Coach insight</h2><div class="note"><div class="body">${escapeHtml(report.coachInsight)}</div></div>`
    : "";

  // Method framing — names the budget method the report was generated
  // under, in its own terms. Legacy reports (pre-2026-06-12) skip it.
  const methodBlock = report.methodSummary
    ? `<p class="muted" style="margin-top:10px;">${
        report.methodName ? `<strong>${escapeHtml(report.methodName)}</strong> · ` : ""
      }${escapeHtml(report.methodSummary)}</p>`
    : "";

  const body = `
    <div class="band">
      <div class="right">${escapeHtml(generated)}</div>
      <div class="eyebrow">${copy.brandName.toUpperCase()} · MONTHLY REPORT</div>
      <h1>${escapeHtml(report.label)}</h1>
      <div class="sub">${escapeHtml(report.headline)}</div>
    </div>
    <div class="stats">
      <div class="stat"><div class="label">Income</div><div class="value">${fmtCents(report.totalIncomeCents)}</div></div>
      <div class="stat"><div class="label">Spent</div><div class="value">${fmtCents(report.totalSpentCents)}</div></div>
      <div class="stat"><div class="label">Saved</div><div class="value">${fmtCents(report.totalSavedCents)}</div></div>
      <div class="stat"><div class="label">Net</div><div class="value">${fmtCents(net)}</div></div>
    </div>
    ${methodBlock}

    <h2>Top categories</h2>
    <table>
      <thead><tr><th>Category</th><th class="right">Spent</th><th class="right">vs budget</th></tr></thead>
      <tbody>${catRows}</tbody>
    </table>

    ${winBlock}

    <h2>Goal progress</h2>
    ${goalRows}

    <p style="margin-top:14px;">${scoreLine}</p>

    ${coachBlock}

    <h2>Next month</h2>
    <p>${escapeHtml(report.nextMonthPreview)}</p>

    <p class="muted" style="margin-top:18px; font-size:7pt;">
      Prepared for ${escapeHtml(firstName)}. The insights in this report are for informational
      purposes only and are not financial, investment, tax, or legal advice.
    </p>
  `;

  return page(
    `Monthly Report · ${report.label}`,
    body,
    `${copy.brandName} · ${copy.tagline} · makeitcompound.com`,
  );
}
