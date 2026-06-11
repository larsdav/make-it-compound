interface CardProps {
  children: React.ReactNode;
  className?: string;
}

/**
 * Shared surface card. `rounded-2xl` is the canonical card radius across the
 * app — match it when hand-rolling a card so corners stay consistent.
 *
 * Carries dark-mode classes so the component is safe to reuse inside the portal
 * (which toggles `.dark`); on the light-only marketing pages the `dark:` part is
 * simply inert.
 */
export default function Card({ children, className = "" }: CardProps) {
  return (
    <div className={`bg-white dark:bg-dark-700 rounded-2xl shadow-sm ${className}`}>
      {children}
    </div>
  );
}
