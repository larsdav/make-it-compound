const callDetails = [
  {
    title: "Completely Free",
    desc: "No cost, no obligation. This call is just about you.",
  },
  {
    title: "30 Minutes",
    desc: "Focused and efficient. We'll cover what matters most.",
  },
  {
    title: "No Pressure",
    desc: "Whether you hire me or not, you'll leave with clarity.",
  },
];

export default function Book() {
  return (
    <>
      <section className="bg-slate-900 text-white py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <span className="inline-block text-emerald-400 font-semibold text-sm uppercase tracking-wider mb-3">
            Book a Call
          </span>
          <h1 className="text-4xl lg:text-5xl font-extrabold mb-4">
            Let's Talk About Your Money Goals
          </h1>
          <p className="text-slate-300 text-lg max-w-xl mx-auto">
            This is a free, 30-minute discovery call. No pressure, no pitch —
            just an honest conversation about where you are and where you want
            to go.
          </p>
        </div>
      </section>

      <section className="py-16 lg:py-20 bg-slate-50">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-10">
            {callDetails.map(({ title, desc }) => (
              <div
                key={title}
                className="text-center bg-white rounded-2xl p-6 shadow-sm"
              >
                <div className="w-3 h-3 rounded-full bg-emerald-500 mx-auto mb-3" />
                <h3 className="font-bold text-slate-900 mb-1">{title}</h3>
                <p className="text-sm text-slate-600">{desc}</p>
              </div>
            ))}
          </div>

          {/* Calendly embed placeholder */}
          <div className="bg-white rounded-2xl shadow-sm p-8 lg:p-12 min-h-96 flex flex-col items-center justify-center text-center border-2 border-dashed border-slate-200">
            <svg
              className="w-12 h-12 text-slate-300 mx-auto mb-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.5}
                d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"
              />
            </svg>
            <p className="text-lg font-semibold text-slate-700 mb-2">
              Calendly Booking Widget
            </p>
            <p className="text-sm text-slate-400 max-w-sm">
              The Calendly embed will appear here once{" "}
              <code className="bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded text-xs">
                NEXT_PUBLIC_CALENDLY_URL
              </code>{" "}
              is configured in your environment variables.
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
