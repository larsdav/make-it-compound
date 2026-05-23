interface SparklineProps {
  values: number[];
  width?: number;
  height?: number;
  stroke?: string;
  fill?: string;
  className?: string;
  ariaLabel?: string;
}

export function Sparkline({
  values,
  width = 80,
  height = 24,
  stroke = "currentColor",
  fill,
  className,
  ariaLabel,
}: SparklineProps) {
  if (!values || values.length < 2) {
    return (
      <div
        className={className}
        style={{ width, height }}
        aria-hidden={!ariaLabel}
        aria-label={ariaLabel}
      />
    );
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const stepX = width / (values.length - 1);
  const points = values.map((v, i) => {
    const x = i * stepX;
    const y = height - ((v - min) / span) * (height - 2) - 1;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });
  const d = `M ${points.join(" L ")}`;
  const dFill = fill ? `${d} L ${width},${height} L 0,${height} Z` : null;
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={className}
      role={ariaLabel ? "img" : undefined}
      aria-label={ariaLabel}
      aria-hidden={!ariaLabel}
    >
      {dFill && <path d={dFill} fill={fill} opacity={0.18} />}
      <path d={d} fill="none" stroke={stroke} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
