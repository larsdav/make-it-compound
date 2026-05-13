type BadgeVariant = "gold" | "green" | "default";

const variantClasses: Record<BadgeVariant, string> = {
  gold: "bg-amber-100 text-amber-800",
  green: "bg-brand-green-light text-brand-green",
  default: "bg-slate-100 text-slate-600",
};

interface BadgeProps {
  children: React.ReactNode;
  variant?: BadgeVariant;
  className?: string;
}

export default function Badge({
  children,
  variant = "default",
  className = "",
}: BadgeProps) {
  return (
    <span
      className={`inline-block text-xs font-semibold px-3 py-1 rounded-full ${variantClasses[variant]} ${className}`}
    >
      {children}
    </span>
  );
}
