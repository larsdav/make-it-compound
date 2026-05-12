import Link from "next/link";

const credentials = [
  "Certified Financial Education Instructor (CFEI)",
  "Former corporate accountant with 10+ years of experience",
  "Personal finance speaker and workshop facilitator",
  "Featured in [Publication], [Publication], and [Publication]",
];

const whoIHelp = [
  {
    title: "The Overwhelmed Family",
    desc: "You're making decent money but it's gone before the month ends. I'll help you see exactly where it's going and take back control.",
  },
  {
    title: "The Late Starter",
    desc: "You feel behind on retirement savings and investing. It's not too late — and I'll show you exactly where to start.",
  },
  {
    title: "The Debt-Stressed",
    desc: "Credit cards, student loans, car payments — you're juggling it all. Let's build a payoff plan that actually works.",
  },
  {
    title: "The First-Gen Builder",
    desc: "No one in your family talked about money. I'll give you the foundation and the confidence you deserve.",
  },
];

export default function About() {
  return (
    <>
      {/* Hero */}
      <section className="bg-slate-900 text-white py-20 lg:py-28">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 items-center">
            <div>
              <span className="inline-block text-emerald-400 font-semibold text-sm uppercase tracking-wider mb-4">
                About
              </span>
              <h1 className="text-5xl font-extrabold mb-5 leading-tight">
                A Coach Who Gets It — Because I've Lived It
              </h1>
              <p className="text-slate-300 text-lg leading-relaxed">
                I'm [Your Name], a personal finance coach dedicated to helping
                middle-income families build the wealth they deserve — with the
                income they already have.
              </p>
            </div>
            <div className="bg-slate-700 rounded-2xl aspect-square lg:aspect-[4/3] flex items-center justify-center text-slate-400 text-sm">
              Photo placeholder
            </div>
          </div>
        </div>
      </section>

      {/* Story */}
      <section className="py-20 bg-white">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <h2 className="text-3xl font-extrabold text-slate-900 mb-8">
            My Story
          </h2>
          <div className="space-y-5 text-slate-600 leading-relaxed text-lg">
            <p>
              Growing up, money was something we worried about — not something
              we talked about. My family worked hard, made decent money, but we
              never seemed to get ahead. No investments, no emergency fund,
              credit cards that never got paid off.
            </p>
            <p>
              When I got my first real job, I repeated every pattern I'd grown
              up with. I spent what I made, avoided looking at my accounts, and
              told myself I'd figure it out someday.
            </p>
            <p>
              Someday came when I hit rock bottom — $40,000 in debt, no
              savings, and no idea where my paycheck was going. That was my
              wake-up call.
            </p>
            <p>
              I spent years learning everything I could about personal finance.
              I paid off every dollar of debt. I built an emergency fund. I
              started investing. And then I realized — this isn't complicated.
              It just needs to be explained the right way, by someone who
              actually understands what it's like to be a regular family just
              trying to get ahead.
            </p>
            <p className="font-semibold text-slate-900">
              That's why I became a coach. And that's why I'm here for you.
            </p>
          </div>
        </div>
      </section>

      {/* Credentials */}
      <section className="py-16 bg-slate-50">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <h2 className="text-3xl font-extrabold text-slate-900 mb-8">
            Credentials & Background
          </h2>
          <ul className="space-y-4">
            {credentials.map((cred) => (
              <li key={cred} className="flex items-start gap-3">
                <div className="w-2 h-2 rounded-full bg-emerald-500 mt-2.5 shrink-0" />
                <span className="text-slate-700 text-lg">{cred}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* Who I help */}
      <section className="py-20 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center mb-12">
            <h2 className="text-3xl font-extrabold text-slate-900 mb-3">
              Who I Help
            </h2>
            <p className="text-slate-600 max-w-xl mx-auto text-lg">
              You don't need to be broke to benefit from coaching. You just need
              to be ready to take control.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            {whoIHelp.map(({ title, desc }) => (
              <div
                key={title}
                className="bg-slate-50 rounded-2xl p-6 border border-slate-100"
              >
                <h3 className="font-bold text-slate-900 mb-2 text-lg">
                  {title}
                </h3>
                <p className="text-slate-600 leading-relaxed">{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="bg-emerald-600 py-16 text-white text-center">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8">
          <h2 className="text-3xl font-extrabold mb-3">
            Ready to Work Together?
          </h2>
          <p className="text-emerald-100 mb-7 text-lg">
            Book a free 30-minute discovery call. No pitch — just a
            conversation about your goals.
          </p>
          <Link
            href="/book"
            className="inline-block bg-white text-emerald-700 px-8 py-4 rounded-xl font-bold text-lg hover:bg-emerald-50 transition-colors"
          >
            Book a Free Call
          </Link>
        </div>
      </section>
    </>
  );
}
