/**
 * CashflowSankey — "where did the money go this month" as a single flow.
 *
 * A two-column Sankey: income on the left fans out into spending categories
 * (+ an "Other" bucket for the long tail) and whatever's left over lands in a
 * green "Saved" node. When spending outruns income, a rose "Overspent" source
 * appears on the left so the diagram still conserves flow and the gap is
 * obvious at a glance.
 *
 * Hand-rolled SVG — no Recharts (that's a 770 KB chunk gated to this route's
 * lazy charts; a Sankey is ~150 lines of bezier math). Server component, zero
 * client JS. Flow is conserved exactly: both columns sum to the same total, so
 * ribbon thicknesses line up on both ends.
 */

import { brand, lightTokens } from "@/lib/brand";

interface CategorySlice {
  name: string;
  color: string;
  cents: number;
}

interface Node {
  label: string;
  color: string;
  cents: number;
  y: number;
  h: number;
  cursor: number; // running offset as ribbons attach
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(cents / 100);
}

const W = 720;
const NODE_W = 14;
const LEFT_X = 150;
const RIGHT_X = W - 150 - NODE_W;
const MID_X = (LEFT_X + NODE_W + RIGHT_X) / 2;
const TOP_PAD = 8;
/** Minimum vertical room a label needs so adjacent labels never overlap. */
const LABEL_LH = 18;
/** Cap on spending categories shown; the rest fold into "Other" so thin
 *  long-tail nodes don't crowd the bottom of the chart. */
const MAX_CATS = 7;

/**
 * Spread label y-positions so none are closer than LABEL_LH, keeping them as
 * near their node centers as possible and inside [top, bottom]. Standard
 * two-pass de-collision: push down where crowded, then pull back up if we
 * overran the bottom edge.
 */
function deCollide(centers: number[], top: number, bottom: number): number[] {
  const y = [...centers];
  for (let i = 1; i < y.length; i++) {
    if (y[i]! < y[i - 1]! + LABEL_LH) y[i] = y[i - 1]! + LABEL_LH;
  }
  for (let i = y.length - 1; i >= 0; i--) {
    const max = i === y.length - 1 ? bottom : y[i + 1]! - LABEL_LH;
    if (y[i]! > max) y[i] = max;
  }
  if (y.length && y[0]! < top) y[0] = top;
  return y;
}


export default function CashflowSankey({
  incomeCents,
  expenseCents,
  categories,
}: {
  incomeCents: number;
  expenseCents: number;
  /** Top spending categories (already sorted desc). The remainder of expense
   *  not covered here folds into an "Other" node. */
  categories: CategorySlice[];
}) {
  // Need real money on at least one side to draw anything meaningful.
  if (incomeCents <= 0 && expenseCents <= 0) return null;

  // Only the largest MAX_CATS get their own ribbon; everything else (the
  // passed-in long tail plus whatever expense isn't itemized) collapses into
  // a single "Other" node so the chart stays legible.
  const shown = categories.filter((c) => c.cents > 0).slice(0, MAX_CATS);
  const shownTotal = shown.reduce((s, c) => s + c.cents, 0);
  const other = Math.max(0, expenseCents - shownTotal);
  const saved = Math.max(0, incomeCents - expenseCents);
  const overspent = Math.max(0, expenseCents - incomeCents);

  // Left = sources of cash, right = where it went. Both sum to `denom`.
  const leftNodes: Node[] = [
    { label: "Income", color: brand.evergreen, cents: incomeCents, y: 0, h: 0, cursor: 0 },
  ];
  if (overspent > 0) {
    leftNodes.push({ label: "From savings", color: brand.danger, cents: overspent, y: 0, h: 0, cursor: 0 });
  }

  const rightNodes: Node[] = shown
    .map((c) => ({ label: c.name, color: c.color || brand.inkTint60, cents: c.cents, y: 0, h: 0, cursor: 0 }));
  if (other > 0) rightNodes.push({ label: "Other", color: lightTokens.textDisabled, cents: other, y: 0, h: 0, cursor: 0 });
  if (saved > 0) rightNodes.push({ label: "Saved", color: brand.evergreen, cents: saved, y: 0, h: 0, cursor: 0 });

  const denom = Math.max(
    leftNodes.reduce((s, n) => s + n.cents, 0),
    rightNodes.reduce((s, n) => s + n.cents, 0),
    1,
  );

  // Height scales with the number of right nodes so there's room for one
  // de-collided label line per node (labels are spread separately below).
  const chartH = Math.max(220, rightNodes.length * 34);
  const scale = chartH / denom;

  // Stack nodes top-down, no gaps (so both columns sum to chartH and ribbons
  // conserve exactly). A 1px rounded rect renders each node crisply anyway.
  let ly = TOP_PAD;
  for (const n of leftNodes) {
    n.h = n.cents * scale;
    n.y = ly;
    n.cursor = ly;
    ly += n.h;
  }
  let ry = TOP_PAD;
  for (const n of rightNodes) {
    n.h = n.cents * scale;
    n.y = ry;
    n.cursor = ry;
    ry += n.h;
  }

  // Greedy flow allocation: fill each right node by pulling from left nodes in
  // order. Conserves exactly because both sides sum to `denom`.
  const ribbons: { d: string; color: string; key: string }[] = [];
  let li = 0;
  for (const r of rightNodes) {
    let need = r.h;
    while (need > 0.5 && li < leftNodes.length) {
      const l = leftNodes[li]!;
      const avail = l.y + l.h - l.cursor;
      const take = Math.min(need, avail);
      const lTop = l.cursor;
      const rTop = r.cursor;
      ribbons.push({
        key: `${l.label}-${r.label}`,
        color: r.color,
        d:
          `M ${LEFT_X + NODE_W} ${lTop} ` +
          `C ${MID_X} ${lTop}, ${MID_X} ${rTop}, ${RIGHT_X} ${rTop} ` +
          `L ${RIGHT_X} ${rTop + take} ` +
          `C ${MID_X} ${rTop + take}, ${MID_X} ${lTop + take}, ${LEFT_X + NODE_W} ${lTop + take} Z`,
      });
      l.cursor += take;
      r.cursor += take;
      need -= take;
      if (l.cursor >= l.y + l.h - 0.5) li++;
    }
  }

  // Single-line labels are spread so they never overlap, even when a node is
  // only a pixel or two tall. Each label keeps a leader line back to its node
  // center when the de-collision pass has nudged it away.
  const labelTop = TOP_PAD + LABEL_LH / 2;
  const labelBottom = TOP_PAD + chartH - LABEL_LH / 2;
  const leftLabelY = deCollide(leftNodes.map((n) => n.y + n.h / 2), labelTop, labelBottom);
  const rightLabelY = deCollide(rightNodes.map((n) => n.y + n.h / 2), labelTop, labelBottom);

  const H = chartH + TOP_PAD * 2;

  return (
    // Hidden below `sm`: the two-column Sankey scales its 720-unit viewBox down
    // to the viewport width, so on a phone the side labels shrink to ~6px and
    // become unreadable. The same income/category data is shown legibly in the
    // SpendingCharts breakdown right below, so dropping it on mobile loses nothing.
    <div className="hidden sm:block bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm dark:shadow-none p-5 sm:p-6">
      <p className="text-xs font-bold uppercase tracking-widest text-brand-gold mb-1">Money Flow</p>
      <h2 className="text-base font-bold text-brand-black dark:text-paper mb-4">
        Where This Month&apos;s Money Went
      </h2>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto"
        role="img"
        aria-label="Sankey diagram of income flowing into spending categories and savings"
      >
        {/* ribbons under nodes */}
        {ribbons.map((rb) => (
          <path key={rb.key} d={rb.d} fill={rb.color} fillOpacity={0.28} />
        ))}

        {/* left nodes + labels */}
        {leftNodes.map((n, i) => {
          const ly = leftLabelY[i]!;
          const nodeMid = n.y + n.h / 2;
          return (
            <g key={`l-${n.label}`}>
              <rect x={LEFT_X} y={n.y} width={NODE_W} height={Math.max(1, n.h)} rx={3} fill={n.color} />
              {Math.abs(ly - nodeMid) > 1 && (
                <line
                  x1={LEFT_X - 2}
                  y1={nodeMid}
                  x2={LEFT_X - 6}
                  y2={ly}
                  className="stroke-gray-300 dark:stroke-dark-200"
                  strokeWidth={1}
                />
              )}
              <text
                x={LEFT_X - 8}
                y={ly}
                textAnchor="end"
                dominantBaseline="middle"
                fontSize={12}
              >
                <tspan className="fill-brand-black dark:fill-white" fontWeight={600}>
                  {n.label}
                </tspan>
                <tspan className="fill-gray-500 dark:fill-dark-300" fontSize={11} dx={6}>
                  {fmt(n.cents)}
                </tspan>
              </text>
            </g>
          );
        })}

        {/* right nodes + labels */}
        {rightNodes.map((n, i) => {
          const ly = rightLabelY[i]!;
          const nodeMid = n.y + n.h / 2;
          return (
            <g key={`r-${n.label}`}>
              <rect x={RIGHT_X} y={n.y} width={NODE_W} height={Math.max(1, n.h)} rx={3} fill={n.color} />
              {Math.abs(ly - nodeMid) > 1 && (
                <line
                  x1={RIGHT_X + NODE_W + 2}
                  y1={nodeMid}
                  x2={RIGHT_X + NODE_W + 6}
                  y2={ly}
                  className="stroke-gray-300 dark:stroke-dark-200"
                  strokeWidth={1}
                />
              )}
              <text
                x={RIGHT_X + NODE_W + 8}
                y={ly}
                textAnchor="start"
                dominantBaseline="middle"
                fontSize={12}
              >
                <tspan className="fill-brand-black dark:fill-white" fontWeight={600}>
                  {n.label}
                </tspan>
                <tspan className="fill-gray-500 dark:fill-dark-300" fontSize={11} dx={6}>
                  {fmt(n.cents)}
                </tspan>
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
