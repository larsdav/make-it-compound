import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "cdn.sanity.io",
      },
    ],
    formats: ["image/avif", "image/webp"],
  },
  compress: true,
  poweredByHeader: false,
};

// Required by @opennextjs/cloudflare for local dev (no-op in production builds)
import("@opennextjs/cloudflare").then((m) =>
  m.initOpenNextCloudflareForDev()
);

export default nextConfig;
