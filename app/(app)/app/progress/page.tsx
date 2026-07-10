import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getProgressForUser } from "@/lib/progress";
import type { ProgressData, ProgressBadge } from "@/lib/progress";
import { Sparkline } from "@/components/app/Sparkline";
import { brand } from "@/lib/brand";
import { fmtDateShort } from "@/lib/format";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import Card from "@/components/ui/Card";
import EmptyState from "@/components/ui/EmptyState";

export const metadata: Metadata = {
  title: "Progress",
  robots: { index: false, follow: false },
};

const BADGE_CATEGORIES: Array<{ key: ProgressBadge["category"]; label: string }> = [
  { key: "journey", label: "Journey" },
  { key: "consistency", label: "Consistency" },
  { key: "milestones", label: "Milestones" },
];

function formatMemberSince(iso: string | null): string | null {
  if (!iso) return null;
  return new Date(iso).toLocaleDateString("en-US", { month: "short", year: "numeric" });
}

/** `ym` is 'YYYY-MM' (see completedMonthKeys in lib/progress). */
function formatMonthLabel(ym: string): string {
  return new Date(`${ym}-01T12:00:00`).toLocaleDateString("en-US", { month: "short", year: "numeric" });
}

function formatEarnedDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export default async function ProgressPage() {
  const user = await getRequestUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const data = await getProgressForUser(user.id, env);
  const memberSince = formatMemberSince(data.memberSince);

  return (
    <PageShell width="standard" className="space-y-6">
      <PageHeader
        eyebrow="Planning"
        title="Progress"
        description={memberSince ? `Member since ${memberSince}` : undefined}
      />

      <ScoreCard data={data} />

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <GreenWeeksCard greenWeeks={data.greenWeeks} />
        <MonthsUnderBudgetCard monthsUnderBudget={data.monthsUnderBudget} />
      </div>

      <BadgeShelf badges={data.badges} />

      <WinsList wins={data.wins} />
    </PageShell>
  );
}

// ── Score card ────────────────────────────────────────────────────────────

function ScoreCard({ data }: { data: ProgressData }) {
  const { currentScore, scoreDelta, scoreHistory, greenWeeks } = data;

  if (currentScore === null) {
    return (
      <Card bordered className="p-6">
        <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
          Budget health score
        </p>
        <p className="text-sm text-gray-500 dark:text-ink-50/65">Your first weekly score lands Monday.</p>
      </Card>
    );
  }

  // Tie the trend line's color to whether the CURRENT score is in the green
  // zone — a warm, non-alarming accent (gold, never danger-red) below it.
  const lineColor = currentScore >= greenWeeks.threshold ? brand.pine : brand.gold;

  return (
    <Card bordered className="p-6">
      <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
        Budget health score
      </p>
      <div className="flex items-baseline gap-3 mb-5">
        <span className="text-4xl font-bold text-brand-black dark:text-ink-50">{currentScore}</span>
        <ScoreDeltaChip delta={scoreDelta} />
      </div>
      {scoreHistory.length >= 2 && (
        <Sparkline
          values={scoreHistory.map((s) => s.score)}
          width={600}
          height={64}
          stroke={lineColor}
          fill={lineColor}
          className="w-full h-16"
          ariaLabel={`Weekly budget health score trend, last ${scoreHistory.length} weeks`}
        />
      )}
    </Card>
  );
}

function ScoreDeltaChip({ delta }: { delta: number | null }) {
  if (delta === null) return null;
  if (delta === 0) {
    return (
      <span className="text-xs font-semibold px-2 py-1 rounded-full bg-stone-100 dark:bg-ink-750 text-gray-500 dark:text-ink-50/65">
        No change
      </span>
    );
  }
  const positive = delta > 0;
  return (
    <span
      className={`text-xs font-semibold px-2 py-1 rounded-full ${
        positive
          ? "bg-brand-green/10 text-brand-green dark:bg-emerald-950/40 dark:text-emerald-400"
          : "bg-brand-gold/10 text-amber-700 dark:bg-amber-950/30 dark:text-brand-gold-light"
      }`}
    >
      {positive ? "▲" : "▼"} {Math.abs(delta)} vs last week
    </span>
  );
}

// ── Streaks ───────────────────────────────────────────────────────────────

function GreenWeeksCard({ greenWeeks }: { greenWeeks: ProgressData["greenWeeks"] }) {
  return (
    <Card bordered className="p-5">
      <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
        Weeks in the green
      </p>
      <p className="text-3xl font-bold text-brand-black dark:text-ink-50">
        {greenWeeks.current}{" "}
        <span className="text-base font-medium text-gray-400 dark:text-ink-50/50">
          week{greenWeeks.current === 1 ? "" : "s"}
        </span>
      </p>
      <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1.5">
        Best: {greenWeeks.best} week{greenWeeks.best === 1 ? "" : "s"} · counts a score of {greenWeeks.threshold}+
      </p>
      <p className="text-[11px] leading-snug text-gray-400 dark:text-ink-50/50 mt-2">
        A quiet week pauses the streak — it never resets to zero.
      </p>
    </Card>
  );
}

function MonthsUnderBudgetCard({ monthsUnderBudget }: { monthsUnderBudget: ProgressData["monthsUnderBudget"] }) {
  return (
    <Card bordered className="p-5">
      <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
        Months under budget
      </p>
      {!monthsUnderBudget.available ? (
        <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed">
          Set up category budgets to start tracking this. Your weeks-in-the-green streak has you covered until then.
        </p>
      ) : (
        <>
          <p className="text-3xl font-bold text-brand-black dark:text-ink-50">
            {monthsUnderBudget.current}{" "}
            <span className="text-base font-medium text-gray-400 dark:text-ink-50/50">
              month{monthsUnderBudget.current === 1 ? "" : "s"}
            </span>
          </p>
          <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1.5 mb-3">
            Best: {monthsUnderBudget.best} month{monthsUnderBudget.best === 1 ? "" : "s"}
          </p>
          <p className="sr-only">
            {monthsUnderBudget.months.filter((m) => m.onBudget === true).length} of{" "}
            {monthsUnderBudget.months.length} months on budget, oldest to newest.
          </p>
          <div className="grid grid-cols-12 gap-1" aria-hidden="true">
            {monthsUnderBudget.months.map((m) => {
              const label = formatMonthLabel(m.month);
              const title =
                m.onBudget === null
                  ? `${label} — no budget that month`
                  : m.onBudget
                    ? `${label} — on budget`
                    : `${label} — over budget`;
              const cellClass =
                m.onBudget === null
                  ? "bg-stone-100 dark:bg-ink-700 opacity-40"
                  : m.onBudget
                    ? "bg-brand-green dark:bg-pine-deep"
                    : "border-2 border-brand-gold dark:border-brand-gold-light bg-transparent";
              return <div key={m.month} className={`aspect-square rounded-sm ${cellClass}`} title={title} />;
            })}
          </div>
          <p className="text-[11px] leading-snug text-gray-400 dark:text-ink-50/50 mt-2">
            An over month breaks the streak — your best run is always saved.
          </p>
        </>
      )}
    </Card>
  );
}

// ── Badges ────────────────────────────────────────────────────────────────

function BadgeShelf({ badges }: { badges: ProgressBadge[] }) {
  return (
    <div>
      <h2 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-4">Badges</h2>
      <div className="space-y-5">
        {BADGE_CATEGORIES.map(({ key, label }) => {
          const items = badges.filter((b) => b.category === key);
          if (items.length === 0) return null;
          return (
            <div key={key}>
              <h3 className="text-xs font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-widest mb-3">
                {label}
              </h3>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {items.map((b) => {
                  const earned = !!b.earnedAt;
                  return (
                    <Card
                      key={b.key}
                      bordered
                      className={`p-4 flex flex-col items-center text-center gap-1.5 ${
                        earned ? "" : "opacity-50 grayscale"
                      }`}
                    >
                      <span className="text-3xl" aria-hidden="true">{b.emoji}</span>
                      <p className="text-sm font-bold text-brand-black dark:text-ink-50">{b.title}</p>
                      <p className="text-xs text-gray-500 dark:text-ink-50/65 leading-snug">
                        {earned ? `Earned ${formatEarnedDate(b.earnedAt!)}` : b.description}
                      </p>
                    </Card>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Wins ──────────────────────────────────────────────────────────────────

function WinsList({ wins }: { wins: ProgressData["wins"] }) {
  return (
    <div>
      <h2 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-4">Recent wins</h2>
      {wins.length === 0 ? (
        <Card bordered>
          <EmptyState
            icon={
              <span className="w-14 h-14 rounded-2xl bg-brand-green/10 text-brand-green flex items-center justify-center text-2xl">
                🎉
              </span>
            }
            title="No wins yet"
            description="Wins land every Friday once there's something to celebrate."
          />
        </Card>
      ) : (
        <Card bordered className="divide-y divide-stone-100 dark:divide-white/8 overflow-hidden">
          {wins.map((w) => (
            <div key={w.weekStart} className="p-4 flex items-start gap-3">
              <span className="text-2xl shrink-0" aria-hidden="true">🎉</span>
              <div className="min-w-0">
                <p className="text-sm font-bold text-brand-black dark:text-ink-50">{w.winTitle}</p>
                <p className="text-sm text-gray-600 dark:text-ink-50/80 mt-0.5">{w.winNarrative}</p>
                <p className="text-xs text-gray-400 dark:text-ink-50/50 mt-1">Week of {fmtDateShort(w.weekStart)}</p>
              </div>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
