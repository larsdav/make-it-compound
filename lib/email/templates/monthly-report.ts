/**
 * Monthly family report email template — plain HTML, table-based, mobile-
 * first single column. No images except the brand wordmark, no flexbox or
 * grid (Gmail/Outlook both choke).
 *
 * ASCII progress bars for goals (10 full blocks max).
 * Unsubscribe footer carries an HMAC-signed token (type=monthly_report).
 */

import type { MonthlyReport } from "@/lib/reports/monthly";

const PRIMARY = "#0E5A41";
const GOLD    = "#D9952B";
const CREAM   = "#FBFAF4";
const BLACK   = "#11281F";

function usd(cents: number): string {
  return `$${Math.round(Math.abs(cents) / 100).toLocaleString()}`;
}

function asciiBar(percent: number): string {
  const filled = Math.round((Math.max(0, Math.min(percent, 100)) / 100) * 10);
  return "█".repeat(filled) + "░".repeat(10 - filled);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function utm(path: string, monthKey: string): string {
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}utm_source=email&utm_medium=monthly_report&utm_campaign=${monthKey}`;
}

export interface RenderInput {
  report:     MonthlyReport;
  firstName:  string;
  siteUrl:    string;
  unsubToken: string;
}

export function renderMonthlyReportHtml(input: RenderInput): string {
  const { report, firstName, siteUrl, unsubToken } = input;
  const dashLink = `${siteUrl}${utm("/app/reports", report.month)}`;
  const unsubUrl = `${siteUrl}/api/notifications/unsubscribe?token=${encodeURIComponent(unsubToken)}&type=monthly_report`;

  const showBudgetComparison = report.showBudgetComparison ?? true;
  const catRows = report.topCategories.map((c) => {
    // Only label over/under for CLASSIC users (showBudgetComparison) AND when
    // the category actually has a budget. Method users (PYF/zero-based/envelope/
    // etc.) have no per-category budgets — the flag suppresses the verdict even
    // if a stale `budgets` row survived a method switch — and unbudgeted classic
    // categories (budgetedCents = 0) read "over" on everything. Show spend alone.
    const overUnder = showBudgetComparison && c.budgetedCents > 0
      ? (c.deltaCents > 0 ? `${usd(c.deltaCents)} over budget` : `${usd(-c.deltaCents)} under budget`)
      : "";
    return `
      <tr>
        <td style="padding:8px 0; color:${BLACK}; font-size:14px;">${c.name}</td>
        <td style="padding:8px 0; color:${BLACK}; font-size:14px; text-align:right;">
          <strong>${usd(c.spentCents)}</strong>${overUnder ? `<br/><span style="color:#5B7567; font-size:12px;">${overUnder}</span>` : ""}
        </td>
      </tr>`;
  }).join("");

  const goalRows = report.goalProgress.length === 0
    ? `<tr><td style="padding:6px 0; color:#5B7567; font-size:13px;">No active goals yet — add one anytime in your dashboard.</td></tr>`
    : report.goalProgress.map((g) => `
      <tr>
        <td style="padding:8px 0;">
          <div style="color:${BLACK}; font-size:14px; font-weight:600;">${g.title}</div>
          <div style="font-family:Menlo,Monaco,Consolas,monospace; color:${PRIMARY}; font-size:14px; letter-spacing:2px;">
            ${asciiBar(g.percent)} ${g.percent}%
          </div>
          <div style="color:#5B7567; font-size:12px;">${usd(g.currentCents)} of ${usd(g.targetCents)}</div>
        </td>
      </tr>`).join("");

  const scoreLine = report.healthScore !== null
    ? `Your budget health score: <strong>${report.healthScore}/100</strong>${
        report.prevHealthScore !== null && report.prevHealthScore !== report.healthScore
          ? ` (${report.healthScore > report.prevHealthScore ? "↑" : "↓"} ${Math.abs(report.healthScore - report.prevHealthScore)} from last month)`
          : ""
      }`
    : `Your first health score lands next week — keep going.`;

  const winBlock = report.biggestWin
    ? `<tr><td style="padding-top:24px;">
         <div style="background:${PRIMARY}; color:#ffffff; padding:18px; border-radius:12px;">
           <div style="font-size:12px; text-transform:uppercase; letter-spacing:1px; opacity:0.85; margin-bottom:6px;">🎉 Biggest Win of the Month</div>
           <div style="font-size:16px; font-weight:700; margin-bottom:4px;">${report.biggestWin.title}</div>
           <div style="font-size:14px; opacity:0.92;">${report.biggestWin.narrative}</div>
         </div>
       </td></tr>`
    : "";

  return `<!doctype html><html><head><meta charset="utf-8"><title>${report.label} report</title></head>
<body style="margin:0; padding:0; background:${CREAM}; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${CREAM}; padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px; width:100%;">
        <tr><td align="center" style="padding:8px 0 22px;">
          <img src="${siteUrl}/icon-192.png" width="46" height="46" alt="Compound" style="display:block; margin:0 auto 10px; border-radius:12px;" />
          <div style="font-size:19px; font-weight:800; letter-spacing:-0.01em; color:${PRIMARY};">Compound</div>
          <div style="margin-top:5px; font-size:12.5px; font-style:italic; color:#5B7567;">Every dollar, building on the last.</div>
        </td></tr>
      </table>
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff; border-radius:16px; max-width:600px; width:100%; border:1px solid #EAEFEC;">
        <tr><td style="height:4px; background:#1C8A64; border-radius:16px 16px 0 0; font-size:0; line-height:0;">&nbsp;</td></tr>
        <tr><td style="padding:32px 28px 12px;">
          <div style="color:${PRIMARY}; font-size:12px; font-weight:700; text-transform:uppercase; letter-spacing:2px;">${report.label}</div>
          <h1 style="margin:8px 0 0; color:${BLACK}; font-size:24px; line-height:1.3;">${report.headline}</h1>
        </td></tr>

        <tr><td style="padding:20px 28px 4px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            <tr>
              <td width="33%" style="padding:8px 0;">
                <div style="color:#5B7567; font-size:11px; text-transform:uppercase; letter-spacing:1px;">Income</div>
                <div style="color:${BLACK}; font-size:20px; font-weight:700;">${usd(report.totalIncomeCents)}</div>
              </td>
              <td width="33%" style="padding:8px 0;">
                <div style="color:#5B7567; font-size:11px; text-transform:uppercase; letter-spacing:1px;">Spent</div>
                <div style="color:#C0392B; font-size:20px; font-weight:700;">${usd(report.totalSpentCents)}</div>
              </td>
              <td width="33%" style="padding:8px 0;">
                <div style="color:#5B7567; font-size:11px; text-transform:uppercase; letter-spacing:1px;">Saved</div>
                <div style="color:${PRIMARY}; font-size:20px; font-weight:700;">${usd(report.totalSavedCents)}</div>
              </td>
            </tr>
          </table>
        </td></tr>

        ${report.safeToSpendCents !== null ? `
        <tr><td style="padding:8px 28px 4px;">
          <div style="background:#E8F2EE; border:1px solid #D1E6DD; border-radius:12px; padding:14px 16px;">
            <div style="color:${PRIMARY}; font-size:11px; text-transform:uppercase; letter-spacing:1px; font-weight:700;">Safe to spend this month</div>
            <div style="color:${BLACK}; font-size:22px; font-weight:800;">${usd(report.safeToSpendCents)}</div>
            <div style="color:#5B7567; font-size:11px; margin-top:2px;">Your income minus your recurring bills — what's free for everything else.</div>
          </div>
        </td></tr>` : ""}

        ${report.methodSummary ? `
        <tr><td style="padding:8px 28px 4px;">
          <div style="background:${CREAM}; border-radius:12px; padding:12px 16px;">
            <div style="color:#5B7567; font-size:12px; line-height:1.5;">${
              report.methodName ? `<strong style="color:${BLACK};">${escapeHtml(report.methodName)}</strong> &middot; ` : ""
            }${escapeHtml(report.methodSummary)}</div>
          </div>
        </td></tr>` : ""}

        <tr><td style="padding:20px 28px 4px;">
          <div style="color:${BLACK}; font-size:14px; font-weight:700; text-transform:uppercase; letter-spacing:1px; margin-bottom:8px;">Top categories</div>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${catRows}</table>
        </td></tr>

        ${winBlock}

        <tr><td style="padding:24px 28px 4px;">
          <div style="color:${BLACK}; font-size:14px; font-weight:700; text-transform:uppercase; letter-spacing:1px; margin-bottom:8px;">Goal progress</div>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${goalRows}</table>
        </td></tr>

        <tr><td style="padding:24px 28px 4px; color:${BLACK}; font-size:14px;">
          ${scoreLine}
        </td></tr>

        <tr><td style="padding:16px 28px 4px;">
          <div style="background:${CREAM}; border-left:4px solid ${GOLD}; padding:14px 16px; border-radius:8px;">
            <div style="color:${BLACK}; font-size:11px; text-transform:uppercase; letter-spacing:1px; margin-bottom:4px;">Coach insight</div>
            <div style="color:${BLACK}; font-size:14px; line-height:1.5;">${report.coachInsight ?? "Keep stacking small wins."}</div>
          </div>
        </td></tr>

        <tr><td style="padding:20px 28px 4px;">
          <div style="color:${BLACK}; font-size:14px; font-weight:700; text-transform:uppercase; letter-spacing:1px; margin-bottom:8px;">Next month</div>
          <div style="color:${BLACK}; font-size:14px; line-height:1.5;">${report.nextMonthPreview}</div>
        </td></tr>

        <tr><td align="center" style="padding:28px 28px 32px;">
          <a href="${dashLink}" style="display:inline-block; background:${PRIMARY}; color:#ffffff; text-decoration:none; padding:12px 24px; border-radius:12px; font-size:14px; font-weight:700;">Open your dashboard →</a>
        </td></tr>
      </table>

      <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px; width:100%;">
        <tr><td align="center" style="padding:16px 28px 0; color:#A8B5AF; font-size:11px; line-height:1.5;">
          The insights and observations in this report are for informational purposes only and are not financial, investment, tax, or legal advice. Make It Compound is not a financial advisor. Consider consulting a qualified professional before making financial decisions.
        </td></tr>
        <tr><td align="center" style="padding:20px 12px; color:#5B7567; font-size:12px; line-height:1.5;">
          You're getting this because monthly reports are enabled in your settings, ${firstName}.<br/>
          <a href="${unsubUrl}" style="color:#5B7567; text-decoration:underline;">Unsubscribe from monthly reports</a> &middot;
          <a href="${siteUrl}/app/settings" style="color:#5B7567; text-decoration:underline;">Settings</a>
        </td></tr>
        <tr><td align="center" style="padding:0 12px 20px; color:#5B7567; font-size:12px; font-style:italic;">
          Every dollar, building on the last.
        </td></tr>
      </table>

    </td></tr>
  </table>
</body></html>`;
}

export function renderMonthlyReportText(report: MonthlyReport, firstName: string, siteUrl: string): string {
  const dash = `${siteUrl}${utm("/app/reports", report.month)}`;
  const lines: string[] = [
    `${report.label} — ${report.headline}`,
    ``,
    `Hi ${firstName},`,
    ``,
    `Income: ${usd(report.totalIncomeCents)}`,
    `Spent:  ${usd(report.totalSpentCents)}`,
    `Saved:  ${usd(report.totalSavedCents)}`,
    ...(report.safeToSpendCents !== null
      ? [``, `Safe to spend this month: ${usd(report.safeToSpendCents)} (income minus recurring bills)`]
      : []),
    ...(report.methodSummary
      ? [``, `${report.methodName ? `${report.methodName}: ` : ""}${report.methodSummary}`]
      : []),
    ``,
    `Top categories:`,
    // Over/under verdict only for classic users with a real category budget —
    // same rule as the HTML rows above (method users show spend alone).
    ...report.topCategories.map((c) => {
      const showDelta = (report.showBudgetComparison ?? true) && c.budgetedCents > 0;
      return showDelta
        ? `  · ${c.name}: ${usd(c.spentCents)} (${c.deltaCents > 0 ? `${usd(c.deltaCents)} over` : `${usd(-c.deltaCents)} under`})`
        : `  · ${c.name}: ${usd(c.spentCents)}`;
    }),
  ];
  if (report.biggestWin) {
    lines.push("", `Win of the month: ${report.biggestWin.title}`, report.biggestWin.narrative);
  }
  if (report.goalProgress.length > 0) {
    lines.push("", "Goal progress:");
    for (const g of report.goalProgress) {
      lines.push(`  · ${g.title}: ${asciiBar(g.percent)} ${g.percent}%  (${usd(g.currentCents)} / ${usd(g.targetCents)})`);
    }
  }
  lines.push("", `Coach insight: ${report.coachInsight ?? ""}`);
  lines.push("", `Next month: ${report.nextMonthPreview}`);
  lines.push("", `Open your dashboard → ${dash}`);
  lines.push(
    "",
    "—",
    "The insights and observations in this report are for informational purposes only and are not financial, investment, tax, or legal advice. Make It Compound is not a financial advisor. Consider consulting a qualified professional before making financial decisions.",
  );
  return lines.join("\n");
}
