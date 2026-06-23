// Standalone shim for `next/link` so the design-system bundle renders outside
// the Next.js runtime. Renders a plain <a>; forwards href/className/onClick and
// any other anchor props. Used by Button + HelpHint.
import type { AnchorHTMLAttributes, ReactNode } from "react";

type LinkProps = {
  href?: string | { pathname?: string };
  children?: ReactNode;
} & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">;

export default function Link({ href, children, ...rest }: LinkProps) {
  const resolved = typeof href === "string" ? href : href?.pathname ?? "#";
  return (
    <a href={resolved} {...rest}>
      {children}
    </a>
  );
}
