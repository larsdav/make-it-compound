"use client";

/**
 * Rent vs. Buy — 30-year apples-to-apples comparison.
 *
 * The honest version most online calculators skip:
 *   • Buying side accounts for property tax, maintenance, insurance,
 *     closing costs, and the equity built via mortgage amortization.
 *   • Renting side accounts for rent inflation AND the opportunity cost
 *     of investing the difference (down payment + buying-cost savings)
 *     at a steady real return.
 *   • Both sides are quoted as "net cost" — money out minus assets built.
 *
 * Pure client-side math (no server, no email gate). The CTA at the bottom
 * of the page is the conversion path.
 */

import { brand, lightTokens } from "@/lib/brand";
import { useMemo, useState } from "react";

function fmt(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

function parseNum(s: string): number {
  const n = parseFloat(s.replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function monthlyMortgage(principal: number, annualRate: number, years: number): number {
  if (principal <= 0) return 0;
  const r = annualRate / 12;
  const n = years * 12;
  if (r === 0) return principal / n;
  return principal * (r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1);
}

interface YearResult {
  year: number;
  rentNet:    number;
  buyNet:     number;
  rentInvest: number;
  homeEquity: number;
  homeValue:  number;
  mortgageBalance: number;
}

function project(input: {
  monthlyRent:        number;
  rentInflationPct:   number;
  homePrice:          number;
  downPaymentPct:     number;
  mortgageRatePct:    number;
  mortgageYears:      number;
  propertyTaxPct:     number;
  maintenancePct:     number;
  insuranceMonthly:   number;
  hoaMonthly:         number;
  closingCostsPct:    number;
  appreciationPct:    number;
  investReturnPct:    number;
  sellingCostsPct:    number;
  horizonYears:       number;
}): YearResult[] {
  const downPayment   = input.homePrice * (input.downPaymentPct / 100);
  const closingCosts  = input.homePrice * (input.closingCostsPct / 100);
  const principal     = input.homePrice - downPayment;
  const mortgagePI    = monthlyMortgage(principal, input.mortgageRatePct / 100, input.mortgageYears);
  const r             = input.mortgageRatePct / 100 / 12;

  let homeValue      = input.homePrice;
  let mortgageBal    = principal;
  let rentInvest     = downPayment + closingCosts;   // renter starts with same cash, invested
  let currentRent    = input.monthlyRent;
  let rentTotalSpent = 0;                            // sunk rent over time
  let buyTotalSpent  = closingCosts;                 // closing costs are sunk

  const out: YearResult[] = [];

  for (let y = 1; y <= input.horizonYears; y++) {
    // Buying side — annual cash outflow + amortization
    const propertyTaxAnnual = homeValue * (input.propertyTaxPct / 100);
    const maintenanceAnnual = homeValue * (input.maintenancePct / 100);
    const insuranceAnnual   = input.insuranceMonthly * 12;
    const hoaAnnual         = input.hoaMonthly * 12;
    let yearInterest = 0;
    for (let m = 0; m < 12; m++) {
      const interest = mortgageBal * r;
      const principalPaid = Math.min(mortgagePI - interest, mortgageBal);
      yearInterest  += interest;
      mortgageBal   -= principalPaid;
      if (mortgageBal <= 0) { mortgageBal = 0; break; }
    }
    const buyCashOut = yearInterest + propertyTaxAnnual + maintenanceAnnual + insuranceAnnual + hoaAnnual;
    buyTotalSpent  += buyCashOut;
    homeValue      *= 1 + input.appreciationPct / 100;

    // Renting side — pay rent, invest the gap if buying would cost more
    const rentYear     = currentRent * 12;
    rentTotalSpent    += rentYear;
    const buyMonthly   = (mortgagePI + propertyTaxAnnual / 12 + maintenanceAnnual / 12 + insuranceAnnual / 12 + hoaAnnual / 12);
    const monthlyGap   = Math.max(0, buyMonthly - currentRent);  // renter invests savings if rent < buy outlay
    rentInvest         = rentInvest * (1 + input.investReturnPct / 100) + monthlyGap * 12;
    currentRent       *= 1 + input.rentInflationPct / 100;

    const sellingCost  = homeValue * (input.sellingCostsPct / 100);
    const homeEquity   = homeValue - mortgageBal - sellingCost;

    const rentNet = rentTotalSpent - rentInvest;             // total sunk minus what they hold
    const buyNet  = buyTotalSpent + downPayment - homeEquity; // total sunk minus equity

    out.push({
      year: y,
      rentNet, buyNet, rentInvest, homeEquity, homeValue, mortgageBalance: mortgageBal,
    });
  }
  return out;
}

export default function RentVsBuyCalculator() {
  const [monthlyRent,       setMonthlyRent]       = useState("2200");
  const [rentInflationPct,  setRentInflationPct]  = useState("3");
  const [homePrice,         setHomePrice]         = useState("450000");
  const [downPaymentPct,    setDownPaymentPct]    = useState("10");
  const [mortgageRatePct,   setMortgageRatePct]   = useState("6.5");
  const [mortgageYears,     setMortgageYears]     = useState("30");
  const [propertyTaxPct,    setPropertyTaxPct]    = useState("1.1");
  const [maintenancePct,    setMaintenancePct]    = useState("1.0");
  const [insuranceMonthly,  setInsuranceMonthly]  = useState("150");
  const [hoaMonthly,        setHoaMonthly]        = useState("0");
  const [closingCostsPct,   setClosingCostsPct]   = useState("3");
  const [appreciationPct,   setAppreciationPct]   = useState("3");
  const [investReturnPct,   setInvestReturnPct]   = useState("7");
  const [sellingCostsPct,   setSellingCostsPct]   = useState("6");
  const [horizonYears,      setHorizonYears]      = useState("30");

  const results = useMemo(() => project({
    monthlyRent:      parseNum(monthlyRent),
    rentInflationPct: parseNum(rentInflationPct),
    homePrice:        parseNum(homePrice),
    downPaymentPct:   parseNum(downPaymentPct),
    mortgageRatePct:  parseNum(mortgageRatePct),
    mortgageYears:    parseNum(mortgageYears),
    propertyTaxPct:   parseNum(propertyTaxPct),
    maintenancePct:   parseNum(maintenancePct),
    insuranceMonthly: parseNum(insuranceMonthly),
    hoaMonthly:       parseNum(hoaMonthly),
    closingCostsPct:  parseNum(closingCostsPct),
    appreciationPct:  parseNum(appreciationPct),
    investReturnPct:  parseNum(investReturnPct),
    sellingCostsPct:  parseNum(sellingCostsPct),
    horizonYears:     parseNum(horizonYears),
  }), [monthlyRent, rentInflationPct, homePrice, downPaymentPct, mortgageRatePct, mortgageYears,
       propertyTaxPct, maintenancePct, insuranceMonthly, hoaMonthly, closingCostsPct,
       appreciationPct, investReturnPct, sellingCostsPct, horizonYears]);

  const final     = results[results.length - 1];
  const breakeven = results.find((r) => r.buyNet < r.rentNet)?.year ?? null;
  const verdict   = !final ? "—" : final.buyNet < final.rentNet ? "Buying wins" : "Renting wins";
  const diff      = !final ? 0 : Math.abs(final.buyNet - final.rentNet);

  return (
    <div className="bg-white rounded-2xl shadow-sm p-6 lg:p-8 space-y-8">
      {/* Inputs */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Group title="Renting">
          <NumberField label="Monthly rent" value={monthlyRent} onChange={setMonthlyRent} prefix="$" />
          <NumberField label="Annual rent increase" value={rentInflationPct} onChange={setRentInflationPct} suffix="%" />
        </Group>
        <Group title="Buying">
          <NumberField label="Home price" value={homePrice} onChange={setHomePrice} prefix="$" />
          <div className="grid grid-cols-2 gap-3">
            <NumberField label="Down payment" value={downPaymentPct} onChange={setDownPaymentPct} suffix="%" />
            <NumberField label="Mortgage rate" value={mortgageRatePct} onChange={setMortgageRatePct} suffix="%" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <NumberField label="Loan term" value={mortgageYears} onChange={setMortgageYears} suffix="yr" />
            <NumberField label="Closing costs" value={closingCostsPct} onChange={setClosingCostsPct} suffix="%" />
          </div>
        </Group>
        <Group title="Ongoing home costs">
          <div className="grid grid-cols-2 gap-3">
            <NumberField label="Property tax" value={propertyTaxPct} onChange={setPropertyTaxPct} suffix="%" />
            <NumberField label="Maintenance" value={maintenancePct} onChange={setMaintenancePct} suffix="%" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <NumberField label="Insurance / mo" value={insuranceMonthly} onChange={setInsuranceMonthly} prefix="$" />
            <NumberField label="HOA / mo" value={hoaMonthly} onChange={setHoaMonthly} prefix="$" />
          </div>
        </Group>
        <Group title="Market assumptions">
          <div className="grid grid-cols-2 gap-3">
            <NumberField label="Home appreciation" value={appreciationPct} onChange={setAppreciationPct} suffix="%" />
            <NumberField label="Investment return" value={investReturnPct} onChange={setInvestReturnPct} suffix="%" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <NumberField label="Selling costs" value={sellingCostsPct} onChange={setSellingCostsPct} suffix="%" />
            <NumberField label="Time horizon" value={horizonYears} onChange={setHorizonYears} suffix="yr" />
          </div>
        </Group>
      </div>

      {/* Verdict */}
      <div className="border-t border-stone-100 pt-6">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-brand-green/5 border border-brand-green/20 rounded-2xl p-5">
            <p className="text-xs font-bold text-brand-green uppercase tracking-wider mb-1">After {horizonYears} years</p>
            <p className="text-2xl font-bold text-brand-black">{verdict}</p>
            <p className="text-xs text-gray-600 mt-1">by {fmt(diff)} in net worth</p>
          </div>
          <div className="bg-stone-50 rounded-2xl p-5">
            <p className="text-xs text-gray-500 uppercase tracking-wider mb-1">Break-even point</p>
            <p className="text-2xl font-bold text-brand-black">
              {breakeven ? `Year ${breakeven}` : "Never"}
            </p>
            <p className="text-xs text-gray-500 mt-1">
              {breakeven ? "When buying overtakes renting" : "Renting stays ahead the whole horizon"}
            </p>
          </div>
          <div className="bg-stone-50 rounded-2xl p-5">
            <p className="text-xs text-gray-500 uppercase tracking-wider mb-1">Home equity (after sale costs)</p>
            <p className="text-2xl font-bold text-brand-black">{final ? fmt(final.homeEquity) : "—"}</p>
            <p className="text-xs text-gray-500 mt-1">Renter portfolio: {final ? fmt(final.rentInvest) : "—"}</p>
          </div>
        </div>
      </div>

      {/* Chart */}
      <div className="border-t border-stone-100 pt-6">
        <h3 className="text-sm font-bold text-brand-black mb-3">Net Cost Over Time</h3>
        <SimpleLineChart data={results} />
        <p className="text-xs text-gray-500 mt-3 leading-relaxed">
          Net cost = total cash spent minus assets built (home equity for buying, invested portfolio for renting).
          Lower line wins.
        </p>
      </div>

      {/* Assumptions footer */}
      <details className="border-t border-stone-100 pt-4">
        <summary className="text-xs font-semibold text-gray-500 cursor-pointer hover:text-brand-black">
          What this calculator assumes (and doesn&apos;t)
        </summary>
        <ul className="text-xs text-gray-500 space-y-1 mt-3 list-disc list-inside leading-relaxed">
          <li>The renter invests the down payment + closing costs from day one, and any monthly cashflow gap when renting is cheaper than owning.</li>
          <li>Home appreciation and investment returns compound annually at the rates you set — real markets are bumpier.</li>
          <li>Tax effects (mortgage interest deduction, capital gains exclusion) are NOT modeled. The standard deduction usually swallows the mortgage benefit anyway.</li>
          <li>Selling costs assume you eventually liquidate the home — if you never sell, equity is paper.</li>
          <li>This is a planning tool, not advice. Run it with your own numbers and talk to a fiduciary before a 7-figure decision.</li>
        </ul>
      </details>
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-3">
      <p className="text-xs font-bold text-gray-500 uppercase tracking-wider">{title}</p>
      {children}
    </div>
  );
}

function NumberField({
  label, value, onChange, prefix, suffix,
}: {
  label:    string;
  value:    string;
  onChange: (v: string) => void;
  prefix?:  string;
  suffix?:  string;
}) {
  return (
    <label className="block">
      <span className="block text-xs text-gray-500 mb-1">{label}</span>
      <div className="relative">
        {prefix && <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-500">{prefix}</span>}
        <input
          type="text"
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={`w-full ${prefix ? "pl-7" : "pl-3"} ${suffix ? "pr-9" : "pr-3"} py-2 border border-stone-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-brand-green`}
        />
        {suffix && <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-gray-500">{suffix}</span>}
      </div>
    </label>
  );
}

function SimpleLineChart({ data }: { data: YearResult[] }) {
  if (data.length === 0) return null;
  const width  = 600;
  const height = 220;
  const padX   = 36;
  const padY   = 20;

  const all = data.flatMap((d) => [d.rentNet, d.buyNet]);
  const minV = Math.min(...all);
  const maxV = Math.max(...all);
  const range = maxV - minV || 1;

  const x = (i: number) => padX + (i / (data.length - 1)) * (width - padX * 2);
  const y = (v: number) => height - padY - ((v - minV) / range) * (height - padY * 2);

  const rentPath = data.map((d, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(d.rentNet).toFixed(1)}`).join(" ");
  const buyPath  = data.map((d, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(d.buyNet).toFixed(1)}`).join(" ");

  const zeroY = y(0);

  return (
    <div className="w-full overflow-x-auto">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Net cost over time">
        {/* zero line */}
        {zeroY >= padY && zeroY <= height - padY && (
          <line x1={padX} y1={zeroY} x2={width - padX} y2={zeroY} stroke={lightTokens.borderPrimary} strokeDasharray="2 4" />
        )}
        {/* paths */}
        <path d={rentPath} fill="none" stroke={brand.gold} strokeWidth={2.5} />
        <path d={buyPath}  fill="none" stroke={brand.pine} strokeWidth={2.5} />
        {/* axis ticks */}
        <text x={padX} y={height - 4} className="text-[10px]" fill={lightTokens.textDisabled}>Yr 1</text>
        <text x={width - padX} y={height - 4} textAnchor="end" className="text-[10px]" fill={lightTokens.textDisabled}>Yr {data.length}</text>
        <text x={4} y={padY + 4} className="text-[10px]" fill={lightTokens.textDisabled}>{fmt(maxV)}</text>
        <text x={4} y={height - padY} className="text-[10px]" fill={lightTokens.textDisabled}>{fmt(minV)}</text>
        {/* legend */}
        <g transform={`translate(${width - 160}, ${padY})`}>
          <rect x={0} y={0} width={10} height={10} fill={brand.pine} rx={2} />
          <text x={16} y={9} className="text-[11px]" fill={brand.ink}>Buying (net cost)</text>
          <rect x={0} y={16} width={10} height={10} fill={brand.gold} rx={2} />
          <text x={16} y={25} className="text-[11px]" fill={brand.ink}>Renting (net cost)</text>
        </g>
      </svg>
    </div>
  );
}
