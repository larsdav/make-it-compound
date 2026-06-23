import Button from "@/components/ui/Button";

type Variant = "primary" | "accent" | "secondary" | "ghost" | "light";

type CTA = {
  label: string;
  href: string;
  variant?: Variant;
};

interface PageHeroProps {
  eyebrow?: string;
  headline: string;
  subtitle?: string;
  ctas?: CTA[];
  footnote?: React.ReactNode;
  imageSlot?: React.ReactNode;
  align?: "left" | "center";
}

export default function PageHero({
  eyebrow,
  headline,
  subtitle,
  ctas,
  footnote,
  imageSlot,
  align = "left",
}: PageHeroProps) {
  const centered = align === "center";

  return (
    <section className="bg-gradient-deep-evergreen text-paper py-20 lg:py-28">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {imageSlot ? (
          /* Two-column layout when an image is provided */
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 items-center">
            <div>
              {eyebrow && (
                <span className="inline-block text-brand-gold font-semibold text-sm uppercase tracking-wider mb-4">
                  {eyebrow}
                </span>
              )}
              <h1 className="text-3xl lg:text-5xl font-bold leading-tight mb-5">
                {headline}
              </h1>
              {subtitle && (
                <p className="text-white/75 text-lg leading-relaxed mb-8 max-w-xl">
                  {subtitle}
                </p>
              )}
              {ctas && ctas.length > 0 && (
                <div className="flex flex-col sm:flex-row gap-4">
                  {ctas.map(({ label, href, variant = "accent" }) => (
                    <Button key={label} href={href} variant={variant} size="lg">
                      {label}
                    </Button>
                  ))}
                </div>
              )}
              {footnote && <div className="mt-5">{footnote}</div>}
            </div>
            <div>{imageSlot}</div>
          </div>
        ) : (
          /* Single-column layout */
          <div
            className={
              centered ? "text-center max-w-3xl mx-auto" : "max-w-3xl"
            }
          >
            {eyebrow && (
              <span className="inline-block text-brand-gold font-semibold text-sm uppercase tracking-wider mb-4">
                {eyebrow}
              </span>
            )}
            <h1 className="text-3xl lg:text-5xl font-bold leading-tight mb-5">
              {headline}
            </h1>
            {subtitle && (
              <p className="text-white/75 text-lg leading-relaxed mb-8">
                {subtitle}
              </p>
            )}
            {ctas && ctas.length > 0 && (
              <div
                className={`flex flex-col sm:flex-row gap-4 ${centered ? "justify-center" : ""}`}
              >
                {ctas.map(({ label, href, variant = "accent" }) => (
                  <Button key={label} href={href} variant={variant} size="lg">
                    {label}
                  </Button>
                ))}
              </div>
            )}
            {footnote && (
              <div className={`mt-5 ${centered ? "text-center" : ""}`}>
                {footnote}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
