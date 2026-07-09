'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  QUIZ_METHOD_INFO,
  QUIZ_QUESTIONS,
  scoreQuiz,
  type QuizMethod,
} from '@/lib/calculators/budget-method-quiz';

/**
 * Interactive consumer budget-method quiz for /tools/budget-method-quiz.
 * Adapted from the coach toolkit's fit quiz — same signal, second-person
 * copy. All scoring is client-side (lib/calculators/budget-method-quiz.ts);
 * answers never leave the browser.
 */

export default function BudgetMethodQuiz() {
  const [answers, setAnswers] = useState<Array<QuizMethod | null>>(
    () => QUIZ_QUESTIONS.map(() => null),
  );

  const answeredCount = answers.filter((a) => a !== null).length;
  const complete = answeredCount === QUIZ_QUESTIONS.length;

  const result = useMemo(
    () => (complete ? scoreQuiz(answers as QuizMethod[]) : null),
    [complete, answers],
  );

  function selectAnswer(questionIdx: number, method: QuizMethod) {
    setAnswers((prev) => prev.map((a, i) => (i === questionIdx ? method : a)));
  }

  function reset() {
    setAnswers(QUIZ_QUESTIONS.map(() => null));
  }

  const winner = result ? QUIZ_METHOD_INFO[result.method] : null;
  const runnerUp = result?.runnerUp ? QUIZ_METHOD_INFO[result.runnerUp] : null;

  return (
    <div className="space-y-6">
      {/* ── Questions ── */}
      <div className="bg-white rounded-2xl shadow-sm p-6 lg:p-8">
        <div className="flex items-baseline justify-between gap-4 mb-8">
          <h2 className="text-lg font-bold text-brand-black">Eight Quick Questions</h2>
          <span className="text-xs font-semibold text-gray-500 whitespace-nowrap" aria-live="polite">
            {answeredCount} of {QUIZ_QUESTIONS.length} answered
          </span>
        </div>

        <ol className="space-y-8">
          {QUIZ_QUESTIONS.map((q, qi) => (
            <li key={q.question}>
              <fieldset>
                <legend className="font-bold text-brand-black text-sm mb-3">
                  {qi + 1}. {q.question}
                </legend>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {q.options.map((opt) => {
                    const selected = answers[qi] === opt.method;
                    return (
                      <label
                        key={opt.label}
                        className={`flex items-start gap-2.5 rounded-xl border-2 px-4 py-3 text-sm leading-relaxed cursor-pointer transition-colors ${
                          selected
                            ? 'border-brand-green bg-brand-green-light text-brand-black'
                            : 'border-gray-200 bg-white text-gray-700 hover:border-brand-green/40'
                        }`}
                      >
                        <input
                          type="radio"
                          name={`budget-method-quiz-q${qi}`}
                          className="sr-only"
                          checked={selected}
                          onChange={() => selectAnswer(qi, opt.method)}
                        />
                        <span
                          aria-hidden="true"
                          className={`mt-0.5 shrink-0 w-4 h-4 rounded-full border-2 flex items-center justify-center ${
                            selected ? 'border-brand-green' : 'border-gray-300'
                          }`}
                        >
                          {selected && <span className="w-2 h-2 rounded-full bg-brand-green" />}
                        </span>
                        <span>{opt.label}</span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            </li>
          ))}
        </ol>

        {!complete && answeredCount > 0 && (
          <p className="mt-8 text-sm text-gray-500">
            Answer {QUIZ_QUESTIONS.length - answeredCount} more{' '}
            {QUIZ_QUESTIONS.length - answeredCount === 1 ? 'question' : 'questions'} to see your
            result.
          </p>
        )}
      </div>

      {/* ── Result ── */}
      {result && winner && (
        <div className="bg-white rounded-2xl shadow-sm p-6 lg:p-8 border-2 border-brand-green" aria-live="polite">
          <p className="text-brand-green font-semibold text-sm uppercase tracking-wider mb-2">
            Your result
          </p>
          <h2 className="text-2xl lg:text-3xl font-bold text-brand-black mb-4">{winner.name}</h2>
          <p className="text-gray-700 leading-relaxed mb-5">{winner.summary}</p>

          <div className="bg-brand-cream rounded-xl px-5 py-4 mb-5">
            <p className="text-xs font-bold text-brand-black uppercase tracking-wide mb-1">
              Best first move
            </p>
            <p className="text-sm text-gray-700 leading-relaxed">{winner.bestFirstMove}</p>
          </div>

          {result.isTie && runnerUp && (
            <p className="text-sm text-gray-600 leading-relaxed mb-5">
              It was a tie with <strong className="text-brand-black">{runnerUp.name}</strong> — we
              broke it toward the simpler method, because it&apos;s easier to add structure later
              than to take it away. If {winner.name} doesn&apos;t click within a month or two,{' '}
              <Link
                href={`/budgeting-methods/${runnerUp.slug}`}
                className="text-brand-green font-semibold underline hover:text-brand-gold"
              >
                {runnerUp.name}
              </Link>{' '}
              is your natural second try.
            </p>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center gap-4">
            <Link
              href="/signup"
              className="inline-flex items-center justify-center bg-brand-green text-white font-bold px-7 py-3.5 rounded-2xl hover:bg-emerald-800 transition-colors text-sm"
            >
              Set Up {winner.name} in Compound →
            </Link>
            <Link
              href={`/budgeting-methods/${winner.slug}`}
              className="inline-flex items-center justify-center text-sm font-semibold text-brand-green hover:text-brand-gold transition-colors"
            >
              Read the full {winner.name} guide
            </Link>
          </div>
          <p className="mt-4 text-xs text-gray-500 leading-relaxed">
            This method is built into Compound — connect your accounts and it runs on your real
            transactions, not estimates. You can switch methods later without starting over.
          </p>

          <button
            onClick={reset}
            className="mt-6 text-xs font-semibold text-gray-500 hover:text-brand-green transition-colors"
          >
            Start over
          </button>
        </div>
      )}
    </div>
  );
}
