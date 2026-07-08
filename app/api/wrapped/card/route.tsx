/**
 * GET /api/wrapped/card?year=YYYY&amounts=1 — the shareable Wrapped image
 * (growth WS-14). Authenticated (your own data only) and PRIVACY-SAFE BY
 * DEFAULT: dollar figures render ONLY with the explicit `amounts=1` opt-in —
 * the default card shows counts and percentages, so a screenshot or share
 * never leaks balances by accident (this default is load-bearing, not
 * polish). Satori/`next/og` in the Worker, same pattern as the blog OG card.
 */

import { ImageResponse } from "next/og";
import type { NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { computeAnnualWrapped } from "@/lib/reports/annual";
import { unauthorized, badRequest } from "@/lib/api-error";

function usd(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString("en-US")}`;
}

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const currentYear = new Date().getUTCFullYear();
  const raw = req.nextUrl.searchParams.get("year");
  const year = raw ? Number(raw) : currentYear;
  if (!Number.isInteger(year) || year < 2020 || year > currentYear) {
    return badRequest("Invalid year");
  }
  const showAmounts = req.nextUrl.searchParams.get("amounts") === "1";

  const env = await getEnvAsync();
  const w = await computeAnnualWrapped(env, user.id, year);

  const stats: Array<{ label: string; value: string }> = [];
  if (w.monthsActive > 0) stats.push({ label: "Months on budget", value: String(w.monthsActive) });
  if (w.savingsRatePct !== null) stats.push({ label: "Savings rate", value: `${w.savingsRatePct}%` });
  if (w.debtPaidCents > 0) {
    stats.push({ label: "Debt paid down", value: showAmounts ? usd(w.debtPaidCents) : "✓ paid down" });
  }
  if (w.goalsCompletedCount > 0) stats.push({ label: "Goals completed", value: String(w.goalsCompletedCount) });
  if (w.netWorthDeltaCents !== null && w.netWorthDeltaCents > 0) {
    stats.push({ label: "Net worth", value: showAmounts ? `+${usd(w.netWorthDeltaCents)}` : "↑ grew" });
  }
  if (w.winsCelebrated > 0) stats.push({ label: "Wins celebrated", value: String(w.winsCelebrated) });

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: 56,
          background: "linear-gradient(135deg, #0F624A 0%, #0A3B2B 100%)",
          color: "#ffffff",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 26, letterSpacing: 6, textTransform: "uppercase", color: "#F2BD55", fontWeight: 700 }}>
            Compound Wrapped
          </div>
          <div style={{ fontSize: 64, fontWeight: 800, marginTop: 10, lineHeight: 1.1 }}>
            My {year}, Compounded
          </div>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 20 }}>
          {stats.slice(0, 6).map((s) => (
            <div
              key={s.label}
              style={{
                display: "flex",
                flexDirection: "column",
                background: "rgba(255,255,255,0.10)",
                borderRadius: 20,
                padding: "20px 26px",
                minWidth: 240,
              }}
            >
              <div style={{ fontSize: 20, color: "#D7E9E0" }}>{s.label}</div>
              <div style={{ fontSize: 44, fontWeight: 800, marginTop: 4 }}>{s.value}</div>
            </div>
          ))}
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ fontSize: 24, color: "#D7E9E0" }}>
            Small wins compound.
          </div>
          <div style={{ fontSize: 24, fontWeight: 700, color: "#F2BD55" }}>
            makeitcompound.com
          </div>
        </div>
      </div>
    ),
    { width: 1200, height: 630 },
  );
}
