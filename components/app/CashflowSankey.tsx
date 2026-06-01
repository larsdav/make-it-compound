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

  const topTotal = categories.reduce((s, c) => s + c.cents, 0);
  const other = Math.max(0, expenseCents - topTotal);
  const saved = Math.max(0, incomeCents - expenseCents);
  const overspent = Math.max(0, expenseCents - incomeCents);

  // Left = sources of cash, right = where it went. Both sum to `denom`.
  const leftNodes: Node[] = [
    { label: "Income", color: "#085041", cents: incomeCents, y: 0, h: 0, cursor: 0 },
  ];
  if (overspent > 0) {
    leftNodes.push({ label: "From savings", color: "#e11d48", cents: overspent, y: 0, h: 0, cursor: 0 });
  }

  const rightNodes: Node[] = categories
    .filter((c) => c.cents > 0)
    .map((c) => ({ label: c.name, color: c.color || "#64748b", cents: c.cents, y: 0, h: 0, cursor: 0 }));
  if (other > 0) rightNodes.push({ label: "Other", color: "#94a3b8", cents: other, y: 0, h: 0, cursor: 0 });
  if (saved > 0) rightNodes.push({ label: "Saved", color: "#16a34a", cents: saved, y: 0, h: 0, cursor: 0 });

  const denom = Math.max(
    leftNodes.reduce((s, n) => s + n.cents, 0),
    rightNodes.reduce((s, n) => s + n.cents, 0),
    1,
  );

  // Height scales with the number of right nodes so labels never collide.
  const chartH = Math.max(220, rightNodes.length * 40);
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

  const H = chartH + TOP_PAD * 2;

  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none p-5 sm:p-6">
      <p className="text-xs font-bold uppercase tracking-widest text-brand-gold mb-1">Money flow</p>
      <h2 className="text-base font-bold text-brand-black dark:text-white mb-4">
        Where this month&apos;s money went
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
        {leftNodes.map((n) => (
          <g key={`l-${n.label}`}>
            <rect x={LEFT_X} y={n.y} width={NODE_W} height={Math.max(1, n.h)} rx={3} fill={n.color} />
            <text
              x={LEFT_X - 8}
              y={n.y + n.h / 2}
              textAnchor="end"
              dominantBaseline="middle"
              className="fill-brand-black dark:fill-white"
              fontSize={12}
              fontWeight={600}
            >
              {n.label}
            </text>
            <text
              x={LEFT_X - 8}
              y={n.y + n.h / 2 + 14}
              textAnchor="end"
              dominantBaseline="middle"
              className="fill-slate-500 dark:fill-slate-400"
              fontSize={11}
            >
              {fmt(n.cents)}
            </text>
          </g>
        ))}

        {/* right nodes + labels */}
        {rightNodes.map((n) => (
          <g key={`r-${n.label}`}>
            <rect x={RIGHT_X} y={n.y} width={NODE_W} height={Math.max(1, n.h)} rx={3} fill={n.color} />
            <text
              x={RIGHT_X + NODE_W + 8}
              y={n.y + n.h / 2}
              textAnchor="start"
              dominantBaseline="middle"
              className="fill-brand-black dark:fill-white"
              fontSize={12}
              fontWeight={600}
            >
              {n.label}
            </text>
            <text
              x={RIGHT_X + NODE_W + 8}
              y={n.y + n.h / 2 + 14}
              textAnchor="start"
              dominantBaseline="middle"
              className="fill-slate-500 dark:fill-slate-400"
              fontSize={11}
            >
              {fmt(n.cents)}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}
