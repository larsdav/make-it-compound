// Standalone shim for `next/image` so the design-system bundle renders outside
// the Next.js runtime. Renders a plain <img>; passes through src/alt/width/
// height/className. Used by Avatar.
import type { ImgHTMLAttributes } from "react";

type ImageProps = {
  src: string;
  alt?: string;
  width?: number;
  height?: number;
} & Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "alt" | "width" | "height">;

export default function Image({ src, alt = "", width, height, ...rest }: ImageProps) {
  return <img src={src} alt={alt} width={width} height={height} {...rest} />;
}
