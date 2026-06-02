"use client";

import { useEffect } from "react";
import { logger } from "@/lib/log";

const log = logger.child({ module: "app.global-error" });

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    log.error("boundary_caught", { err: error, digest: error.digest });
  }, [error]);

  return (
    <html>
      <body>
        <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: "2rem", fontFamily: "sans-serif" }}>
          <div style={{ textAlign: "center", maxWidth: "24rem" }}>
            <p style={{ fontSize: "2.5rem", marginBottom: "1rem" }}>⚠️</p>
            <h2 style={{ fontSize: "1.125rem", fontWeight: "bold", marginBottom: "0.5rem" }}>Something Went Wrong</h2>
            <p style={{ fontSize: "0.875rem", color: "#64748b", marginBottom: "1.5rem" }}>
              A critical error occurred. Please refresh the page.
            </p>
            <button
              onClick={reset}
              style={{ padding: "0.625rem 1.25rem", backgroundColor: "#085041", color: "white", borderRadius: "0.75rem", fontSize: "0.875rem", fontWeight: "600", border: "none", cursor: "pointer" }}
            >
              Try again
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
