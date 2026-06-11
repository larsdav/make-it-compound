/**
 * Renders the user's avatar — either the WebP from R2 if one has been
 * uploaded, or initials in the brand-green circle as a fallback.
 *
 * Server-component-safe. No client JS needed for the static render —
 * the image URL is versioned (`avatars/<id>-<ts>.webp`) so the browser
 * + CDN cache it for a year without any cache-busting work in the app.
 */
import { r2Url } from "@/lib/r2-public-url";

interface Props {
  avatarKey: string | null;
  email:     string;
  name?:     string | null;
  size?:     number;
  className?: string;
}

function initialsFrom(name: string | null | undefined, email: string): string {
  if (name && name.trim()) {
    const parts = name.trim().split(/\s+/);
    if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
    return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
  }
  return email.slice(0, 2).toUpperCase();
}

export default function UserAvatar({
  avatarKey,
  email,
  name,
  size      = 32,
  className = "",
}: Props) {
  const px = `${size}px`;
  const base = `rounded-full shrink-0 object-cover ${className}`;

  if (avatarKey) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={r2Url(avatarKey)}
        alt=""
        width={size}
        height={size}
        style={{ width: px, height: px }}
        className={`${base} bg-stone-100 dark:bg-ink-750`}
        loading="lazy"
        decoding="async"
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      style={{ width: px, height: px, fontSize: Math.max(10, Math.round(size * 0.36)) }}
      className={`${base} bg-brand-green dark:bg-pine-deep text-white flex items-center justify-center font-bold`}
    >
      {initialsFrom(name, email)}
    </div>
  );
}
