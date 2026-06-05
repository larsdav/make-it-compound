"use client";

import { useReportWebVitals } from "next/web-vitals";

/**
 * Reports Core Web Vitals (LCP, CLS, INP, FCP, TTFB) to /api/vitals so they
 * appear in Cloudflare Worker logs / Sentry alongside server-side events.
 *
 * Only fires in production and only when the browser is idle (sendBeacon),
 * so it has zero impact on the metrics it measures.
 */
export function WebVitals() {
  useReportWebVitals((metric) => {
    if (process.env.NODE_ENV !== "production") return;

    const body = JSON.stringify({
      name:  metric.name,
      value: Math.round(metric.value),
      id:    metric.id,
      rating: metric.rating,
    });

    if (navigator.sendBeacon) {
      navigator.sendBeacon("/api/vitals", body);
    } else {
      fetch("/api/vitals", { method: "POST", body, keepalive: true }).catch(() => {});
    }
  });

  return null;
}
