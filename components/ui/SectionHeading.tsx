/**
 * Marketing-site section heading (centered eyebrow + h2 + optional subtitle).
 * This is the light-only marketing counterpart to the portal's
 * `components/app/PageHeader` (gold eyebrow, h1) — they use different scales and
 * eyebrow colours on purpose; keep them separate.
 */
interface SectionHeadingProps {
  title: string;
  subtitle?: string;
  eyebrow?: string;
  align?: "left" | "center";
  goldAccent?: boolean;
}

export default function SectionHeading({
  title,
  subtitle,
  eyebrow,
  align = "center",
  goldAccent = false,
}: SectionHeadingProps) {
  const centered = align === "center";

  return (
    <div className={`max-w-2xl ${centered ? "text-center mx-auto" : "text-left"}`}>
      {eyebrow && (
        <span className="inline-block text-brand-green font-semibold text-sm uppercase tracking-wider mb-3">
          {eyebrow}
        </span>
      )}
      <h2 className="text-3xl lg:text-4xl font-bold text-brand-black leading-tight">
        {title}
      </h2>
      {goldAccent && (
        <div
          className={`mt-3 h-1 w-12 bg-brand-gold rounded-full ${centered ? "mx-auto" : ""}`}
        />
      )}
      {subtitle && (
        <p className="mt-4 text-lg text-gray-600 leading-relaxed">{subtitle}</p>
      )}
    </div>
  );
}
