import Image from "next/image";

type AvatarSize = "sm" | "md" | "lg";

const sizePx: Record<AvatarSize, number> = { sm: 32, md: 48, lg: 64 };
const sizeClass: Record<AvatarSize, string> = {
  sm: "w-8 h-8 text-xs",
  md: "w-12 h-12 text-sm",
  lg: "w-16 h-16 text-base",
};

function getInitials(name: string) {
  return name
    .split(" ")
    .map((n) => n[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

interface AvatarProps {
  src?: string;
  name: string;
  size?: AvatarSize;
}

export default function Avatar({ src, name, size = "md" }: AvatarProps) {
  const px = sizePx[size];

  if (src) {
    return (
      <div
        className={`relative ${sizeClass[size]} rounded-full overflow-hidden bg-brand-green-light shrink-0`}
      >
        <Image
          src={src}
          alt={name}
          width={px}
          height={px}
          className="object-cover"
        />
      </div>
    );
  }

  return (
    <div
      role="img"
      aria-label={name}
      className={`${sizeClass[size]} rounded-full bg-brand-green dark:bg-pine-deep text-white flex items-center justify-center font-semibold shrink-0`}
    >
      <span aria-hidden="true">{getInitials(name)}</span>
    </div>
  );
}
